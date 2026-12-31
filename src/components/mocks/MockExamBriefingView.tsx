'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  assessmentActionRow,
  assessmentDisclosureChevron,
  assessmentDisclosureSummary,
  assessmentIntervention,
  assessmentPolicyBand,
  assessmentQuietAction,
} from '@/components/assessments/assessment-presentation';
import { UnassistedPolicyRow } from '@/components/assessments/UnassistedPolicyRow';
import { useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { markAttemptFreshStart } from '@/lib/assessments/offline-buffer';
import {
  ABANDON_NO_REPLY_MESSAGE,
  START_CHECKING_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  computeSaveRetryDelayMs,
  fetchWithTimeout,
} from '@/lib/assessments/offline-save';
import { checkStartOutcomeOnce } from '@/components/assessments/briefing-recovery';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import {
  formatActiveAttemptDisplayName,
  formatMockBriefingAbandonConfirmMessage,
  formatMockExamName,
} from '@/lib/course/learner-copy';
import type { ExamCode } from '@/lib/content/exam-registry';
import { mocksIndexHref } from '@/lib/course/exam-urls';
import { formatAccuracyPct } from '@/lib/mastery/types';
import {
  computeBriefingRemainingSeconds,
  formatRemainingTime,
  isSameFormActiveAttempt,
} from '@/lib/mocks/format-remaining';
import type { MockExamBriefingDTO } from '@/lib/mocks/types';
import { getScoreTextClass } from '@/lib/ui/score-bands';

export interface MockExamBriefingViewProps {
  initialBriefing: MockExamBriefingDTO;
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

/**
 * Strictly read-only pre-start briefing for a timed Mock Exam.
 * NEVER starts a clock on load; enforces active-attempt and active-Tutor Wait/Stop gates,
 * renders the inline readiness note with study links & per-visit "Start anyway" strictly
 * on first attempts of Mock Exams 2–4 when gaps exist, omits warnings on Mock Exam 1,
 * and clearly labels subsequent retakes as `Practice`.
 */
function resolveServerOffsetMs(serverNow: string | undefined): number | null {
  if (!serverNow) return null;
  const parsed = Date.parse(serverNow);
  if (!Number.isFinite(parsed)) return null;
  return parsed - Date.now();
}

export function MockExamBriefingView({
  initialBriefing,
  examCode = null,
  showExamParam = false,
  openCourseCount = 1,
}: MockExamBriefingViewProps) {
  const mocksHref = examCode
    ? mocksIndexHref({ exam: examCode, showExamParam: Boolean(showExamParam) })
    : '/mocks';
  const router = useRouter();
  const [briefing, setBriefing] = useState<MockExamBriefingDTO>(initialBriefing);
  const [activeAttempt, setActiveAttempt] = useState<ActiveAssessmentAttemptSummary | null>(
    initialBriefing.activeAttempt
  );
  const [activeTutorTurn, setActiveTutorTurn] = useState<ActiveTutorTurnHint | null>(
    initialBriefing.activeTutorTurn
  );

  const serverOffsetMsRef = useRef<number | null>(
    resolveServerOffsetMs(initialBriefing.serverNow)
  );
  const [runningRemainingSeconds, setRunningRemainingSeconds] = useState<number>(() =>
    initialBriefing.activeAttempt
      ? computeBriefingRemainingSeconds(
          initialBriefing.activeAttempt,
          resolveServerOffsetMs(initialBriefing.serverNow)
        )
      : 0
  );

  const [waitingForTutor, setWaitingForTutor] = useState(false);
  const [readyAfterWait, setReadyAfterWait] = useState(false);

  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const [abandonBusy, setAbandonBusy] = useState(false);

  const [startBusy, setStartBusy] = useState(false);
  const [checkingStartOutcome, setCheckingStartOutcome] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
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
  const expiryRefreshAttemptsRef = useRef(0);
  const lastExpiryRefreshAtRef = useRef<number | null>(null);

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
    const offset = resolveServerOffsetMs(initialBriefing.serverNow);
    serverOffsetMsRef.current = offset;
    if (initialBriefing.activeAttempt) {
      setRunningRemainingSeconds(
        computeBriefingRemainingSeconds(initialBriefing.activeAttempt, offset)
      );
    }
  }, [initialBriefing]);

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
          formKind: 'mock_exam',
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
        `/api/mocks/${encodeURIComponent(initialBriefing.formId)}`,
        {
          cache: 'no-store',
          credentials: 'same-origin',
        },
        TEST_REQUEST_TIMEOUT_MS
      );
      if (!res.ok) return;
      const fresh = (await res.json()) as MockExamBriefingDTO;
      if (checkingStartOutcomeRef.current) return;
      const offset = resolveServerOffsetMs(fresh.serverNow);
      if (offset !== null) {
        serverOffsetMsRef.current = offset;
      }
      setBriefing(fresh);
      setActiveAttempt(fresh.activeAttempt);
      if (fresh.activeAttempt) {
        const nextRem = computeBriefingRemainingSeconds(
          fresh.activeAttempt,
          serverOffsetMsRef.current
        );
        setRunningRemainingSeconds(nextRem);
        if (nextRem > 0) {
          expiryRefreshAttemptsRef.current = 0;
          lastExpiryRefreshAtRef.current = null;
        }
      } else {
        expiryRefreshAttemptsRef.current = 0;
        lastExpiryRefreshAtRef.current = null;
      }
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
    if (startBusy || checkingStartOutcome || !initialBriefing.isPublished) return;
    setStartBusy(true);
    setErrorMessage(null);
    let didNavigate = false;
    try {
      const res = await fetchWithTimeout(
        `/api/assessments/${encodeURIComponent(initialBriefing.formId)}/start`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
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
        extractClientErrorMessage(body, `Could not start mock exam (${res.status})`, res.status)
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

  const plainTitle = formatMockExamName({
    displayOrder: briefing.displayOrder,
    stableFormId: briefing.stableFormId,
    formId: briefing.formId,
    rawTitle: briefing.title,
  });
  const isActiveAttemptGate = Boolean(activeAttempt);
  const activeAttemptDisplayName = activeAttempt
    ? formatActiveAttemptDisplayName({
        activeAttempt,
        targetExamCode: examCode ?? 'ccar-f',
        openCourseCount,
      })
    : '';
  const abandonConfirmMessage = formatMockBriefingAbandonConfirmMessage({
    activeAttempt,
    targetExamCode: examCode ?? 'ccar-f',
    openCourseCount,
  });
  const isThisTestRunning = isSameFormActiveAttempt(
    { formId: briefing.formId, stableFormId: briefing.stableFormId, formKind: 'mock_exam' },
    activeAttempt
  );
  const isTutorTurnGate = !isActiveAttemptGate && (Boolean(activeTutorTurn) || waitingForTutor);
  const isReadyManualStart = !isActiveAttemptGate && !isTutorTurnGate && readyAfterWait;
  const isPracticeRetake = briefing.nextAttemptKind === 'practice';
  const isFlatMock = briefing.scenarioCount === 0;
  const showReadinessNote =
    !briefing.isColdBaselineForm && briefing.showReadinessWarning;

  // Live countdown when THIS Mock Exam is running; auto-updates into Attempt history when time runs out
  useEffect(() => {
    if (!isThisTestRunning || !activeAttempt) return;

    const tick = () => {
      const next = computeBriefingRemainingSeconds(activeAttempt, serverOffsetMsRef.current);
      setRunningRemainingSeconds(next);

      if (next <= 0) {
        const nowMs = Date.now();
        if (
          expiryRefreshAttemptsRef.current < 8 &&
          (lastExpiryRefreshAtRef.current === null || nowMs - lastExpiryRefreshAtRef.current >= 1_500)
        ) {
          expiryRefreshAttemptsRef.current += 1;
          lastExpiryRefreshAtRef.current = nowMs;
          void refreshBriefingFromServer().then(() => {
            router.refresh();
          });
        }
      }
    };

    tick();
    const timerId = setInterval(tick, 1_000);
    return () => clearInterval(timerId);
  }, [isThisTestRunning, activeAttempt, refreshBriefingFromServer, router]);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      data-testid="mock-briefing-view"
      data-attempt-kind={briefing.nextAttemptKind}
      className="page flex-1 py-6 sm:py-9 focus:outline-none"
    >
      <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
        <ol className="flex flex-wrap items-baseline gap-x-2">
          <li>
            <Link href={mocksHref} className={assessmentQuietAction}>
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
        <div className="flex flex-wrap items-baseline gap-x-2 text-note">
          <span className="text-ink-muted">Timed mock exam</span>
          {isPracticeRetake ? (
            <span
              data-testid="mock-practice-badge"
              className="text-note font-medium text-ink-muted"
            >
              Practice
            </span>
          ) : (
            <span
              data-testid="mock-first-attempt-badge"
              className="text-note font-medium text-ink-muted"
            >
              First attempt
            </span>
          )}
        </div>

        <h1
          id="mock-briefing-headline"
          className="mt-1.5 font-display text-display text-balance text-ink"
        >
          {plainTitle}
        </h1>

        {/* Format, timer, scoring, and rules */}
        <dl
          data-testid="mock-briefing-policy"
          className={assessmentPolicyBand}
        >
          <div className="min-w-[min(100%,12rem)] flex-1">
            <dt className="text-note text-ink-faint">Format</dt>
            <dd
              data-testid="mock-briefing-format"
              className="mt-1 text-body font-medium text-ink tabular-nums"
            >
              {isFlatMock
                ? `${briefing.questionCount} questions`
                : `${briefing.questionCount} questions · ${briefing.scenarioCount} ${
                    briefing.scenarioCount === 1 ? 'scenario' : 'scenarios'
                  }`}
            </dd>
          </div>
          <div className="min-w-[min(100%,12rem)] flex-1">
            <dt className="text-note text-ink-faint">Timer</dt>
            <dd className="mt-1 text-body font-medium text-ink tabular-nums">
              {briefing.timeLimitMinutes} min strict
            </dd>
            <dd className="mt-0.5 text-note text-ink-faint">
              No pause · Auto-submits when time runs out
            </dd>
          </div>
          <div className="min-w-[min(100%,12rem)] flex-1">
            <dt className="text-note text-ink-faint">Scoring</dt>
            <dd className="mt-1 text-body font-medium text-ink">
              {isPracticeRetake ? 'Practice retake' : 'First attempt'}
            </dd>
            <dd className="mt-0.5 text-note text-ink-faint">Separate from topic tests</dd>
          </div>
          <UnassistedPolicyRow summary={briefing.unassistedPolicySummary} />
        </dl>

        {/* Practice Retake Notice (when first attempt already exists) */}
        {isPracticeRetake && briefing.firstAttemptScore && (
          <section
            aria-label="Practice retake notice"
            data-testid="mock-practice-notice"
            className="mt-5 max-w-[66ch]"
          >
            <h2 className="text-ui font-medium text-ink">
              This sitting is labeled <strong className="font-semibold text-ink">Practice</strong>
            </h2>
            <p className="mt-1.5 text-ui text-ink-muted">
              Your saved first-attempt score is{' '}
              <span
                className={`font-semibold tabular-nums ${getScoreTextClass(
                  briefing.firstAttemptScore.overallAccuracyPct
                )}`}
              >
                {formatAccuracyPct(briefing.firstAttemptScore.overallAccuracyPct)} (
                {briefing.firstAttemptScore.overallCorrect}/
                {briefing.firstAttemptScore.overallTotal})
              </span>
              . Starting a practice retake will not overwrite your first-attempt score, change your
              topic test progress, or alter your review suggestions.
            </p>
            <div className="mt-3">
              <Link
                href={briefing.firstAttemptScore.resultsUrl}
                className={assessmentQuietAction}
              >
                View first-attempt results
              </Link>
            </div>
          </section>
        )}

        {/* Cold Baseline Note on Mock exam 1 (zero readiness warning!) */}
        {briefing.isColdBaselineForm && !isPracticeRetake && (
          <p
            data-testid="mock-cold-baseline-note"
            className="mt-5 max-w-[66ch] text-ui text-ink-muted"
          >
            Mock exam 1 is available anytime as an optional baseline. Your score is tracked
            separately and will never lower your topic test progress.
          </p>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="mock-briefing-error"
            className={`${assessmentIntervention} mt-5 border-s-bad text-ui text-bad`}
          >
            {errorMessage}
          </div>
        )}

        {!initialBriefing.isPublished && (
          <div
            data-testid="mock-not-published-notice"
            className="mt-5 text-ui text-ink-muted"
          >
            This mock exam is not available yet.
          </div>
        )}

        {/* Gate 1: This mock exam or another assessment attempt is already in_progress */}
        {isActiveAttemptGate && activeAttempt && (
          <section
            aria-label={isThisTestRunning ? 'Running mock exam' : 'Active assessment conflict'}
            data-testid="attempt-active-gate"
            className={`${assessmentIntervention} mt-6 border-s-warn`}
          >
            {isThisTestRunning ? (
              <h2 className="text-title text-ink tabular-nums">
                {plainTitle} is running. {formatRemainingTime(runningRemainingSeconds)}.
              </h2>
            ) : (
              <>
                <h2 className="text-title text-ink">
                  Another assessment is already in progress
                </h2>
                <p className="mt-2 text-ui text-ink-muted">
                  Only one active assessment can run at a time. Resume{' '}
                  <span className="font-medium text-ink">{activeAttemptDisplayName}</span> or explicitly
                  abandon it before starting a new timed mock exam.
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

        {/* Gate 2: Active Tutor turn streaming */}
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
              You take mock exams without the Tutor, so a Tutor reply can’t run at the same time.
              Stop the reply now or wait until it finishes — your {briefing.timeLimitMinutes}-minute timer will never start
              automatically.
            </p>

            {waitingForTutor ? (
              <div data-testid="gate-waiting-panel" className="mt-5 space-y-4">
                <p role="status" className="text-ui text-ink-body">
                  Waiting for your Tutor reply to finish… When it completes, a manual Start now
                  button will appear (the {briefing.timeLimitMinutes}-minute clock will never auto-start).
                </p>
                <div className={assessmentActionRow}>
                  <button
                    type="button"
                    disabled={startBusy || checkingStartOutcome || !initialBriefing.isPublished}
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
                  disabled={startBusy || checkingStartOutcome || !initialBriefing.isPublished}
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

        {/* Gate 2b: Manual Start now after waiting (NEVER auto-starts timed clock!) */}
        {isReadyManualStart && (
          <section
            aria-label="Ready to start"
            data-testid="gate-ready-panel"
            className={`${assessmentIntervention} mt-6 border-s-ok`}
          >
            <h2 className="text-title text-ink">Tutor reply finished</h2>
            <p className="mt-2 text-ui text-ink-muted">
              No Tutor reply is running. Click Start now whenever you are ready to begin your{' '}
              {briefing.timeLimitMinutes}-minute mock exam.
            </p>
            <div className={`${assessmentActionRow} mt-4`}>
              <button
                type="button"
                disabled={startBusy || checkingStartOutcome || !initialBriefing.isPublished}
                onClick={() => void handleStart('start')}
                data-testid="gate-start-now"
                className="btn-primary btn-lg"
              >
                {startBusy ? 'Starting…' : 'Start now'}
              </button>
              <Link href={mocksHref} className={assessmentQuietAction}>
                Back to mock exams
              </Link>
            </div>
          </section>
        )}

        {/* Start CTA (Mock Exam 1, Mock 2–4 with or without readiness note, or Practice retakes) */}
        {!isActiveAttemptGate && !isTutorTurnGate && !isReadyManualStart && (
          <div className={`${assessmentActionRow} mt-6`}>
            <button
              type="button"
              disabled={startBusy || checkingStartOutcome || !initialBriefing.isPublished}
              onClick={() => void handleStart('start')}
              data-testid="start-mock-button"
              className="btn-primary btn-lg"
            >
              {startBusy
                ? 'Starting mock exam…'
                : isPracticeRetake
                  ? 'Start Practice retake'
                  : `Start ${plainTitle}`}
            </button>
            <Link href={mocksHref} className={assessmentQuietAction}>
              Back to mock exams
            </Link>
          </div>
        )}

        {/* Readiness Note on first attempts of Mock Exams 2–4 when gaps exist (closed accordion below buttons) */}
        {!isActiveAttemptGate &&
          !isTutorTurnGate &&
          !isReadyManualStart &&
          showReadinessNote && (
            <div className="mt-7">
              <details
                data-testid="mock-readiness-warning"
                className="group rounded-2xl border border-line bg-surface px-5 py-1.5 sm:px-6"
              >
                <summary
                  data-testid="mock-readiness-summary"
                  className={assessmentDisclosureSummary}
                >
                  <span>
                    Readiness note: {briefing.readinessGaps.length}{' '}
                    {briefing.readinessGaps.length === 1 ? 'thing' : 'things'} to review first
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className={assessmentDisclosureChevron}
                  />
                </summary>
                <div className="border-t border-line pt-3">
                  <p className="text-ui text-ink-muted">
                    You still have exam areas below 80% or open review suggestions. Save fresh mock
                    exams for when you are ready, or start anyway if you prefer to test now.
                  </p>

                  <ul
                    data-testid="mock-readiness-gaps-list"
                    className="mt-4 divide-y divide-line border-t border-line"
                  >
                    {briefing.readinessGaps.map((gap) => (
                      <li
                        key={gap.id}
                        data-testid={`readiness-gap-${gap.id}`}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                      >
                        <div className="min-w-0">
                          <p className="text-ui font-medium text-ink break-words">{gap.label}</p>
                          <p className="text-note text-ink-muted">{gap.detail}</p>
                        </div>
                        <Link
                          href={gap.href}
                          data-testid={`readiness-gap-link-${gap.id}`}
                          className={assessmentQuietAction}
                        >
                          Study topic
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </div>
          )}
      </section>

      {/* Past Submitted / Expired Attempts History (Only shown once attempts exist; abandoned attempts NEVER appear) */}
      {briefing.pastAttempts.length > 0 && (
        <section
          aria-labelledby="mock-history-heading"
          data-testid="mock-briefing-history"
          className="mt-10 max-w-3xl"
        >
          <h2 id="mock-history-heading" className="text-title text-ink">
            Attempt history
          </h2>
          <p className="mt-1 text-note text-ink-faint">
            Your first graded attempt is always kept; later attempts are labeled Practice.
            Abandoned attempts are not listed.
          </p>

          <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface px-5 sm:px-6">
            {briefing.pastAttempts.map((item) => (
              <li
                key={item.attemptId}
                data-testid={`mock-history-attempt-${item.attemptId}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    {item.accuracyPct !== null && item.correctCount !== null ? (
                      <span
                        className={`text-body font-semibold tabular-nums ${getScoreTextClass(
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
                    <span className="text-note font-medium text-ink-muted">
                      {item.attemptKind === 'first_attempt' ? 'First attempt' : 'Practice'}
                    </span>
                    {item.autoSubmittedOnExpiry && (
                      <span className="text-note text-warn">
                        Auto-submitted at time limit
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-note text-ink-faint">
                    <time dateTime={item.submittedAt || item.startedAt || undefined}>
                      {formatTimestamp(item.submittedAt || item.startedAt, useLocalTimeZone)}
                    </time>
                  </p>
                </div>
                <Link href={item.resultsUrl} className={assessmentQuietAction}>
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
