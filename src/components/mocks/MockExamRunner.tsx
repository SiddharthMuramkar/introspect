'use client';

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleAlert, Clock, Eye, EyeOff, Flag } from 'lucide-react';
import {
  clearAttemptLocalState,
  clearAttemptOfflineBuffer,
  consumeAttemptFreshStart,
  getAttemptBufferStorageKey,
  getUnconfirmedAnswerOfflineEntries,
  getUnconfirmedFlagOfflineEntries,
  isEntryAnswerConfirmed,
  readAttemptExpiredUnsavedAnswers,
  readAttemptLocalState,
  readAttemptOfflineBuffer,
  writeAttemptExpiredUnsavedAnswers,
  writeAttemptLocalState,
  writeAttemptOfflineEntry,
  type AttemptOfflineBuffer,
  type ExpiredUnsavedAnswer,
} from '@/lib/assessments/offline-buffer';
import {
  ABANDON_NO_REPLY_MESSAGE,
  REVIEW_FETCH_TIMEOUT_MS,
  SUBMIT_FLUSH_WAIT_MS,
  SUBMIT_NO_REPLY_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  classifyUnsavedAnswerForPosition,
  computeResultsExpiredUnsavedDiff,
  computeSaveRetryDelayMs,
  fetchWithTimeout,
  formatBlockedSubmitBody,
  formatOfflineWaitingStatus,
  formatTimeUpBannerText,
  isAbortError,
  keepPicturedMockText,
  listUngradedAnswers,
  resolveSaveAnnouncementTransition,
  type SaveAnnouncementBucket,
  type VisualSaveStatus,
} from '@/lib/assessments/offline-save';
import {
  countSelectedOptions,
  formatDisplayLettersCompact,
  formatDisplayLettersProse,
  isQuestionAnswered,
  normalizePickCount,
  normalizeSelectedOptionIds,
  resolveItemLetters,
  sameAnswer,
  toggleMultipleResponseOption,
} from '@/lib/assessments/multi-response';
import {
  formatScenarioHeading,
  resolveScenarioShortNameOrNull,
  stripScenarioPrefix,
} from '@/lib/assessments/scenario-labels';
import type {
  ActiveAttemptDetailDTO,
  AttemptItemDTO,
  AttemptResponseStateDTO,
  AttemptScenarioDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import {
  DOUBLE_CLICK_GUARD_MS,
  createDoubleClickGuard,
} from '@/lib/ui/double-click-guard';
import { AttemptOptions } from '@/components/assessments/AttemptOptions';
import { AttemptQuestionChoices } from '@/components/assessments/AttemptQuestionChoices';
import styles from '@/components/assessments/assessment-runner.module.css';
import { AttemptAbandonDialog } from '@/components/assessments/AttemptAbandonDialog';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import {
  adjustServerOffsetMs,
  buildSaveResponseRequestBody,
  clearReviewHashIfDirect,
  hasPushedQuestionEntryBeforeReview,
  getAnswersNewerThanServer,
  hasUncertainAnswerSave,
  hydrateResponsesFromDeviceBuffer,
  isPageNewerThanSavedClock,
  isReviewHistoryActive,
  mayHoldEarlierAnswer,
  mergeServerItemsIntoResponses,
  mergeStorageBufferIntoResponses,
  parseServerNowMs,
  pushReviewHistoryEntry,
  reconcileSavedResponse,
  resolveBaseResponseForMutation,
  resolveLastTouchedItemPosition,
  resolveStartOffsetMs,
  trackSentAnswer,
  type LocalResponseMap,
  type ServerAnswerTimes,
  type UncertainAnswerSaves,
} from '@/components/assessments/runner-sync';

const VERIFY_TIMEOUT_MS = 5_000;

export interface MockExamRunnerProps {
  initialAttempt: ActiveAttemptDetailDTO;
}

type NavFilter = 'all' | 'unanswered' | 'flagged';
type RunnerMode = 'question' | 'review';
type MobileTab = 'scenario' | 'question';
type EndedElsewhereState = { reason: 'submitted' | 'abandoned'; href: string };

interface ScenarioGroup {
  scenarioId: string;
  scenarioNumber: number;
  title: string;
  archetype: string;
  bodyMarkdown: string;
  artifacts: Array<Record<string, unknown>>;
  items: AttemptItemDTO[];
}

const EXPIRY_RETRY_SCHEDULE_MS = [2_000, 5_000, 10_000, 15_000] as const;
const MAX_RETRY_AFTER_MS = 30_000;
const TIMER_ANNOUNCE_THRESHOLDS: ReadonlyArray<{ seconds: number; message: string }> = [
  { seconds: 900, message: '15 minutes remaining.' },
  { seconds: 300, message: '5 minutes remaining. Timer is now visible.' },
  { seconds: 60, message: '1 minute remaining.' },
];

export function computeExpiryRetryDelayMs(
  attemptIndex: number,
  retryAfterHeader?: string | null
): number {
  if (retryAfterHeader) {
    const trimmed = retryAfterHeader.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsedSeconds = Number.parseFloat(trimmed);
      if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
        return Math.min(MAX_RETRY_AFTER_MS, Math.max(1_000, Math.round(parsedSeconds * 1000)));
      }
    }
  }

  const safeIndex = Math.max(0, Math.min(attemptIndex, EXPIRY_RETRY_SCHEDULE_MS.length - 1));
  return EXPIRY_RETRY_SCHEDULE_MS[safeIndex];
}

export function resolveTimerThresholdAnnouncement(
  remainingSeconds: number,
  announcedThresholds: Set<number>
): string | null {
  if (remainingSeconds <= 0) return null;

  let chosenMessage: string | null = null;
  for (const threshold of TIMER_ANNOUNCE_THRESHOLDS) {
    if (remainingSeconds <= threshold.seconds && !announcedThresholds.has(threshold.seconds)) {
      announcedThresholds.add(threshold.seconds);
      chosenMessage = threshold.message;
    }
  }
  return chosenMessage;
}

function buildInitialResponses(attempt: ActiveAttemptDetailDTO): LocalResponseMap {
  const map: LocalResponseMap = {};
  for (const item of attempt.items) {
    const orderedOptionIds = item.options.map((o) => o.optionId);
    const selection = normalizeSelectedOptionIds(
      item.response.selectedOptionIds,
      item.response.selectedOptionId,
      orderedOptionIds
    );
    map[item.itemPosition] = {
      selectedOptionId: selection?.[0] ?? null,
      selectedOptionIds: selection,
      flagged: item.response.flagged,
      sequenceRev: item.response.sequenceRev,
      updatedAt: item.response.updatedAt,
      answerUpdatedAtMs: item.response.answerUpdatedAtMs ?? null,
      flagUpdatedAtMs: item.response.flagUpdatedAtMs ?? null,
    };
  }
  return map;
}

function buildInitialServerConfirmedOptionIds(
  attempt: ActiveAttemptDetailDTO
): Record<number, string[] | null> {
  const map: Record<number, string[] | null> = {};
  for (const item of attempt.items) {
    const orderedOptionIds = item.options.map((o) => o.optionId);
    map[item.itemPosition] = normalizeSelectedOptionIds(
      item.response.selectedOptionIds,
      item.response.selectedOptionId,
      orderedOptionIds
    );
  }
  return map;
}

function addSortedUnique(prev: number[], value: number): number[] {
  if (prev.includes(value)) return prev;
  return [...prev, value].sort((a, b) => a - b);
}

function removeValue(prev: number[], value: number): number[] {
  if (!prev.includes(value)) return prev;
  return prev.filter((item) => item !== value);
}

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function computeRemainingFromClock(expiresAtMs: number, serverOffsetMs: number): number {
  const serverNowMs = Date.now() + serverOffsetMs;
  const diffMs = expiresAtMs - serverNowMs;
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 1000);
}

function renderScenarioArtifact(
  artifact: Record<string, unknown>,
  index: number
): { title: string; content: string; kind: string | null } | null {
  const rawContent =
    typeof artifact.content === 'string'
      ? artifact.content
      : typeof artifact.body === 'string'
        ? artifact.body
        : typeof artifact.snippet === 'string'
          ? artifact.snippet
          : null;
  if (!rawContent) return null;
  const title =
    typeof artifact.title === 'string'
      ? artifact.title
      : typeof artifact.filename === 'string'
        ? artifact.filename
        : typeof artifact.name === 'string'
          ? artifact.name
          : `Artifact ${index + 1}`;
  const rawKind =
    typeof artifact.kind === 'string'
      ? artifact.kind
      : typeof artifact.format === 'string'
        ? artifact.format
        : null;
  const kind = rawKind ? rawKind.trim().toLowerCase() : null;
  return { title, content: rawContent, kind };
}

export interface MockExamTimerProps {
  expiresAtMs: number;
  serverOffsetMs: number;
  expiredLock: boolean;
  isVerifying?: boolean;
  endedElsewhere?: boolean;
  announcementsPaused?: boolean;
  onExpired: () => void;
}

/**
 * Isolated self-contained countdown timer for the timed mock exam header.
 * Owns 1-second tick state, Hide/Show toggle, <= 5:00 auto-expand, and
 * single-fire polite threshold announcements so per-second ticks never
 * re-render the scenario brief, stem, options, or 60-item navigator.
 */
function MockExamTimerImpl({
  expiresAtMs,
  serverOffsetMs,
  expiredLock,
  isVerifying = false,
  endedElsewhere = false,
  announcementsPaused = false,
  onExpired,
}: MockExamTimerProps) {
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() =>
    computeRemainingFromClock(expiresAtMs, serverOffsetMs)
  );
  const [timerHidden, setTimerHidden] = useState<boolean>(false);
  const [announcement, setAnnouncement] = useState<string>('');
  const announcementsPausedRef = useRef(announcementsPaused);
  announcementsPausedRef.current = announcementsPaused;

  const notifiedExpiredRef = useRef<boolean>(expiredLock);
  const [announcedThresholds] = useState<Set<number>>(
    () =>
      new Set(
        TIMER_ANNOUNCE_THRESHOLDS.filter((t) => remainingSeconds <= t.seconds).map(
          (t) => t.seconds
        )
      )
  );

  useEffect(() => {
    if (endedElsewhere) {
      setTimerHidden(false);
      return;
    }

    if (expiredLock) {
      notifiedExpiredRef.current = true;
      setRemainingSeconds(0);
      setTimerHidden(false);
      return;
    }

    if (isVerifying) {
      return;
    }

    const tick = () => {
      const rem = computeRemainingFromClock(expiresAtMs, serverOffsetMs);
      setRemainingSeconds(rem);

      // Mandatory auto-expand at <= 5:00
      if (rem <= 300) {
        setTimerHidden(false);
      }

      if (!announcementsPausedRef.current) {
        const nextAnnouncement = resolveTimerThresholdAnnouncement(rem, announcedThresholds);
        if (nextAnnouncement) setAnnouncement(nextAnnouncement);
      }

      if (rem <= 0) {
        if (!notifiedExpiredRef.current) {
          notifiedExpiredRef.current = true;
          onExpired();
        }
      } else {
        notifiedExpiredRef.current = false;
      }
    };

    tick();
    const intervalId = setInterval(tick, 500);
    return () => clearInterval(intervalId);
  }, [
    expiresAtMs,
    serverOffsetMs,
    expiredLock,
    isVerifying,
    endedElsewhere,
    onExpired,
    announcedThresholds,
  ]);

  const showPlaceholderClock = (isVerifying && !expiredLock) || endedElsewhere;
  const effectiveRemaining = expiredLock ? 0 : remainingSeconds;
  const isUrgent = !showPlaceholderClock && effectiveRemaining <= 300;
  const isWarn = !showPlaceholderClock && !isUrgent && effectiveRemaining <= 900;
  const timerState: 'waiting' | 'expired' | 'urgent' | 'warn' | 'normal' =
    showPlaceholderClock
      ? 'waiting'
      : expiredLock || effectiveRemaining <= 0
        ? 'expired'
        : isUrgent
          ? 'urgent'
          : isWarn
            ? 'warn'
            : 'normal';
  const effectiveTimerHidden = timerHidden && !isUrgent && !expiredLock && !showPlaceholderClock;

  const timerClass =
    timerState === 'expired' || timerState === 'urgent'
      ? 'text-bad'
      : timerState === 'warn'
        ? 'text-warn'
        : timerState === 'waiting'
          ? 'text-ink-muted'
          : 'text-ink';

  return (
    <div className="flex items-center overflow-hidden rounded-full border border-line bg-raised">
      {effectiveTimerHidden ? (
        <span
          data-testid="mock-timer-hidden-indicator"
          className="inline-flex items-center px-3 py-1 text-note font-medium text-ink-muted"
        >
          Timer hidden
        </span>
      ) : (
        <span
          role="timer"
          aria-live="off"
          data-testid="mock-timer-display"
          data-timer-state={timerState}
          className={`inline-flex items-center gap-1.5 px-3 py-1 text-note font-semibold tabular-nums ${timerClass}`}
        >
          <Clock aria-hidden="true" className="size-3.5 shrink-0" />
          {showPlaceholderClock ? (
            <span className="inline-grid text-center after:invisible after:col-start-1 after:row-start-1 after:h-0 after:overflow-hidden after:content-['0:00:00']">
              <span className="col-start-1 row-start-1">-:--:--</span>
            </span>
          ) : (
            <span>{formatHms(effectiveRemaining)}</span>
          )}
        </span>
      )}

      <button
        type="button"
        disabled={isUrgent || expiredLock || showPlaceholderClock}
        aria-label={effectiveTimerHidden ? 'Show timer' : 'Hide timer'}
        title={
          isUrgent
            ? 'Timer stays visible under 5 minutes remaining'
            : effectiveTimerHidden
              ? 'Show countdown timer'
              : 'Hide countdown timer (auto-expands at 5:00)'
        }
        data-testid="mock-timer-toggle"
        onClick={() => {
          if (!isUrgent && !expiredLock && !showPlaceholderClock) {
            setTimerHidden((prev) => !prev);
          }
        }}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 border-s border-line px-3 py-1 text-note font-medium text-ink-muted outline-offset-[-3px] transition-colors hover:bg-raised-hover hover:text-ink disabled:opacity-60 sm:pointer-fine:min-h-10 sm:pointer-fine:min-w-10"
      >
        {effectiveTimerHidden ? (
          <>
            <Eye aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">Show timer</span>
          </>
        ) : (
          <>
            <EyeOff aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">Hide timer</span>
          </>
        )}
      </button>

      <div
        role="status"
        aria-live={announcementsPaused ? 'off' : 'polite'}
        aria-atomic="true"
        data-testid="mock-timer-announcement"
        className="sr-only"
      >
        {announcement}
      </div>
    </div>
  );
}

export const MockExamTimer = React.memo(MockExamTimerImpl);

/**
 * Plain distraction-free 60-item / 4-Scenario timed mock exam runner.
 * STRICTLY ZERO TopNav, ZERO Course links, ZERO A2UI runtime imports, and ZERO answer keys.
 */
export function MockExamRunner({ initialAttempt }: MockExamRunnerProps) {
  const router = useRouter();
  const { attemptId, learnerId, title, items } = initialAttempt;

  const [responses, setResponses] = useState<LocalResponseMap>(() =>
    buildInitialResponses(initialAttempt)
  );
  const [currentPosition, setCurrentPosition] = useState<number>(() =>
    resolveLastTouchedItemPosition(initialAttempt.items)
  );
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [mode, setMode] = useState<RunnerMode>('question');
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [reviewLoading, setReviewLoading] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('question');
  const [isDesktopSplit, setIsDesktopSplit] = useState<boolean>(false);
  const [questionScrollResetKey, setQuestionScrollResetKey] = useState<number>(0);
  const [questionAnnouncement, setQuestionAnnouncement] = useState<string>('');
  const [saveAnnouncement, setSaveAnnouncement] = useState<string>('');

  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktopSplit(mql.matches);
    update();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => mql.removeEventListener('change', update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);

  // Strict server-synced deadline parameters (passed into isolated <MockExamTimer>)
  const initialExpiresMs = initialAttempt.expiresAt
    ? Date.parse(initialAttempt.expiresAt)
    : Date.now() + 7200 * 1000;
  const initialServerOffsetMs =
    initialAttempt.serverNow && Number.isFinite(Date.parse(initialAttempt.serverNow))
      ? Date.parse(initialAttempt.serverNow) - Date.now()
      : 0;
  const safeInitialExpiresMs = Number.isFinite(initialExpiresMs)
    ? initialExpiresMs
    : Date.now() + 7200 * 1000;

  const [timerClock, setTimerClock] = useState<{
    expiresAtMs: number;
    serverOffsetMs: number;
  }>({
    expiresAtMs: safeInitialExpiresMs,
    serverOffsetMs: initialServerOffsetMs,
  });

  const expiresAtMsRef = useRef<number>(safeInitialExpiresMs);
  const uncertainAnswerSavesRef = useRef<UncertainAnswerSaves>(new Map());
  const serverAnswerTimesRef = useRef<ServerAnswerTimes>(new Map());
  const pageServerNowRef = useRef<string | undefined>(initialAttempt.serverNow);
  const serverOffsetMsRef = useRef<number>(initialServerOffsetMs);
  const lastClickServerMsRef = useRef<number>(0);

  const computeRemainingSeconds = useCallback((): number => {
    return computeRemainingFromClock(expiresAtMsRef.current, serverOffsetMsRef.current);
  }, []);

  const [expiredLock, setExpiredLock] = useState<boolean>(
    () => computeRemainingFromClock(safeInitialExpiresMs, initialServerOffsetMs) <= 0
  );
  const [expirySyncing, setExpirySyncing] = useState<boolean>(false);
  const [expirySyncError, setExpirySyncError] = useState<string | null>(null);
  const [expiredUnsavedBannerText, setExpiredUnsavedBannerText] = useState<string | null>(null);
  const [endedElsewhere, setEndedElsewhere] = useState<EndedElsewhereState | null>(null);

  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [inFlightCount, setInFlightCount] = useState<number>(0);
  const [pendingAnswerPositions, setPendingAnswerPositions] = useState<number[]>([]);
  const [pendingFlagPositions, setPendingFlagPositions] = useState<number[]>([]);
  const [failedAnswerPositions, setFailedAnswerPositions] = useState<number[]>([]);
  const [failedFlagPositions, setFailedFlagPositions] = useState<number[]>([]);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);

  const [savingForSubmit, setSavingForSubmit] = useState<boolean>(false);
  const [showBlockedSubmitBox, setShowBlockedSubmitBox] = useState<boolean>(false);
  const [submitFeedbackScrollNonce, setSubmitFeedbackScrollNonce] = useState<number>(0);
  const [submitBusy, setSubmitBusy] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNoReplyPolling, setSubmitNoReplyPolling] = useState<boolean>(false);

  const [abandonDialogOpen, setAbandonDialogOpen] = useState<boolean>(false);
  const [abandonBusy, setAbandonBusy] = useState<boolean>(false);
  const [abandonError, setAbandonError] = useState<string | null>(null);

  const stickyHeaderRef = useRef<HTMLDivElement | null>(null);
  const [stickyHeaderHeight, setStickyHeaderHeight] = useState<number>(56);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const scenarioTabRef = useRef<HTMLButtonElement | null>(null);
  const questionTabRef = useRef<HTMLButtonElement | null>(null);
  const submitFeedbackRef = useRef<HTMLDivElement | null>(null);

  const itemByPosition = useMemo(
    () => new Map<number, AttemptItemDTO>(items.map((item) => [item.itemPosition, item])),
    [items]
  );
  const itemByPositionRef = useRef<Map<number, AttemptItemDTO>>(itemByPosition);
  itemByPositionRef.current = itemByPosition;

  const responsesRef = useRef<LocalResponseMap>(responses);
  responsesRef.current = responses;
  const serverConfirmedOptionIdsRef = useRef<Record<number, string[] | null>>(
    buildInitialServerConfirmedOptionIds(initialAttempt)
  );
  const currentPositionRef = useRef<number>(currentPosition);
  currentPositionRef.current = currentPosition;
  const modeRef = useRef<RunnerMode>(mode);
  modeRef.current = mode;
  const isVerifyingRef = useRef<boolean>(isVerifying);
  isVerifyingRef.current = isVerifying;
  const expiredLockRef = useRef<boolean>(expiredLock);
  expiredLockRef.current = expiredLock;
  const endedElsewhereRef = useRef<EndedElsewhereState | null>(endedElsewhere);
  endedElsewhereRef.current = endedElsewhere;
  const pendingAnswerPositionsRef = useRef<number[]>(pendingAnswerPositions);
  pendingAnswerPositionsRef.current = pendingAnswerPositions;
  const pendingFlagPositionsRef = useRef<number[]>(pendingFlagPositions);
  pendingFlagPositionsRef.current = pendingFlagPositions;
  const submitNoReplyPollingRef = useRef<boolean>(submitNoReplyPolling);
  submitNoReplyPollingRef.current = submitNoReplyPolling;
  const prevAnnouncedBucketRef = useRef<SaveAnnouncementBucket>('saved');
  const expiredUnsavedCapturedRef = useRef<boolean>(false);

  const isMountedRef = useRef<boolean>(true);
  const redirectedRef = useRef<boolean>(false);
  const isFreshStartRef = useRef<boolean | null>(null);
  const hasLocalPositionRef = useRef<boolean>(false);
  const verifyTokenRef = useRef<number>(0);
  const verifyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const pendingReplaceUrlRef = useRef<string | null>(null);
  const pendingReplaceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expiryRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expiryAbortRef = useRef<AbortController | null>(null);
  const expirySyncInFlightRef = useRef<boolean>(false);
  const expiryRetryAttemptRef = useRef<number>(0);
  const submitAttemptTokenRef = useRef<number>(0);
  const reviewFetchTokenRef = useRef<number>(0);

  const retryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const retryAttemptsRef = useRef<Map<string, number>>(new Map());
  const inFlightPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());

  const submitPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitPollAttemptRef = useRef<number>(0);
  const submitPollInFlightRef = useRef<boolean>(false);

  // Per-tab scroll preservation refs (Scenario scroll preserved per scenarioId across all 15 items)
  const scenarioPaneRef = useRef<HTMLElement | null>(null);
  const questionPaneRef = useRef<HTMLElement | null>(null);
  const questionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingQuestionFocusRef = useRef<boolean>(false);
  const pendingReviewFocusRef = useRef<boolean>(false);
  const prevNextGuardRef = useRef(createDoubleClickGuard());
  const reviewSwapGuardRef = useRef(createDoubleClickGuard());
  const reviewClickSpotRef = useRef<{
    rect: { left: number; top: number; right: number; bottom: number };
    x: number | null;
    y: number | null;
  } | null>(null);
  const pendingMobileTabScrollRef = useRef<boolean>(false);
  const suppressScenarioScrollSaveRef = useRef<boolean>(false);
  const scenarioScrollByIdRef = useRef<Record<string, number>>({});
  const scenarioWindowScrollByIdRef = useRef<Record<string, number>>({});
  const questionScrollRef = useRef<number>(0);
  const questionWindowScrollRef = useRef<number>(0);

  const resultsPath = `/attempts/${encodeURIComponent(attemptId)}/results`;
  const fallbackReturnUrl =
    initialAttempt.returnUrl || `/mocks/${encodeURIComponent(initialAttempt.formId)}`;
  const signInAttemptHref = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}`)}`;
  const signInResultsHref = `/sign-in?returnTo=${encodeURIComponent(resultsPath)}`;

  const addPendingPosition = useCallback((kind: 'answer' | 'flag', pos: number) => {
    if (kind === 'answer') {
      const next = addSortedUnique(pendingAnswerPositionsRef.current, pos);
      pendingAnswerPositionsRef.current = next;
      setPendingAnswerPositions(next);
    } else {
      const next = addSortedUnique(pendingFlagPositionsRef.current, pos);
      pendingFlagPositionsRef.current = next;
      setPendingFlagPositions(next);
    }
  }, []);

  const removePendingPosition = useCallback((kind: 'answer' | 'flag', pos: number) => {
    if (kind === 'answer') {
      const next = removeValue(pendingAnswerPositionsRef.current, pos);
      pendingAnswerPositionsRef.current = next;
      setPendingAnswerPositions(next);
    } else {
      const next = removeValue(pendingFlagPositionsRef.current, pos);
      pendingFlagPositionsRef.current = next;
      setPendingFlagPositions(next);
    }
  }, []);

  const removePendingPositionsBatch = useCallback(
    (kind: 'answer' | 'flag', positions: readonly number[]) => {
      if (positions.length === 0) return;
      const set = new Set(positions);
      if (kind === 'answer') {
        const next = pendingAnswerPositionsRef.current.filter((p) => !set.has(p));
        pendingAnswerPositionsRef.current = next;
        setPendingAnswerPositions(next);
      } else {
        const next = pendingFlagPositionsRef.current.filter((p) => !set.has(p));
        pendingFlagPositionsRef.current = next;
        setPendingFlagPositions(next);
      }
    },
    []
  );

  const retrySinglePendingRef = useRef<
    (itemPosition: number, kind: 'answer' | 'flag', options?: { force?: boolean }) => Promise<boolean>
  >(async () => false);

  const sendUnsavedAnswers = useCallback(
    (positions: readonly number[]) => {
      for (const pos of positions) {
        if (pendingAnswerPositionsRef.current.includes(pos)) continue;
        addPendingPosition('answer', pos);
        void retrySinglePendingRef.current(pos, 'answer');
      }
    },
    [addPendingPosition]
  );

  // `replacesMs` keeps a click newer than the answer it replaces even when a page restored
  // from cache carries an old server clock; otherwise the server would ignore the click.
  const allocateClickServerMs = useCallback((replacesMs = 0): number => {
    const estimated = Math.round(Date.now() + serverOffsetMsRef.current);
    const next = Math.max(estimated, lastClickServerMsRef.current + 1, replacesMs + 1);
    lastClickServerMsRef.current = next;
    return next;
  }, []);

  // Saved on this device too, so a page restored from cache starts from the best known clock.
  const syncServerClock = useCallback(
    (serverNow: string | undefined, sentAtMs: number) => {
      const serverNowMs = parseServerNowMs(serverNow);
      if (serverNowMs === null) return;
      const offsetMs = adjustServerOffsetMs(serverOffsetMsRef.current, serverNow, sentAtMs);
      serverOffsetMsRef.current = offsetMs;
      writeAttemptLocalState(learnerId, attemptId, { serverOffsetMs: offsetMs, serverNowMs });
    },
    [attemptId, learnerId]
  );

  const clearRetryForKey = useCallback((key: string) => {
    const existing = retryTimersRef.current.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      retryTimersRef.current.delete(key);
    }
    retryAttemptsRef.current.delete(key);
  }, []);

  const clearAllSaveRetryTimers = useCallback(() => {
    for (const timer of retryTimersRef.current.values()) {
      clearTimeout(timer);
    }
    retryTimersRef.current.clear();
    retryAttemptsRef.current.clear();
  }, []);

  const stopSubmitNoReplyPolling = useCallback(() => {
    if (submitPollTimerRef.current !== null) {
      clearTimeout(submitPollTimerRef.current);
      submitPollTimerRef.current = null;
    }
    submitPollAttemptRef.current = 0;
    submitPollInFlightRef.current = false;
    setSubmitNoReplyPolling(false);
  }, []);

  const cancelPendingSubmit = useCallback(() => {
    submitAttemptTokenRef.current += 1;
    setSavingForSubmit(false);
    setShowBlockedSubmitBox(false);
    setSubmitError(null);
    stopSubmitNoReplyPolling();
  }, [stopSubmitNoReplyPolling]);

  /** True when the server had no answer here and no answer older than this one was sent. */
  const isOnlyAnswerSent = useCallback(
    (pos: number, serverConfirmed: string[] | null, answerMs: number | null | undefined) =>
      sameAnswer(serverConfirmed, null) &&
      !mayHoldEarlierAnswer(uncertainAnswerSavesRef.current, pos, answerMs),
    []
  );

  // `gradedItems` holds the answers the server graded, once it has closed the exam.
  const captureExpiredUnsavedSnapshot = useCallback((gradedItems?: readonly AttemptItemDTO[]) => {
    if (expiredUnsavedCapturedRef.current && !gradedItems) return;
    const buffer = readAttemptOfflineBuffer(learnerId, attemptId);
    const pendingSet = new Set<number>(pendingAnswerPositionsRef.current);
    for (const entry of getUnconfirmedAnswerOfflineEntries(learnerId, attemptId)) {
      pendingSet.add(entry.itemPosition);
    }
    for (const pos of getAnswersNewerThanServer(
      responsesRef.current,
      serverAnswerTimesRef.current
    )) {
      pendingSet.add(pos);
    }
    const sortedPositions = Array.from(pendingSet).sort((a, b) => a - b);

    const snapshotEntries: ExpiredUnsavedAnswer[] = [];
    const blankNumbers: number[] = [];
    const earlierNumbers: number[] = [];
    const unsureNumbers: number[] = [];
    const onlyAnswerSentNumbers: number[] = [];

    for (const pos of sortedPositions) {
      const item = itemByPositionRef.current.get(pos);
      const orderedOptionIds = item?.options.map((o) => o.optionId);
      const isMultiResponse = normalizePickCount(item?.pickCount) !== null;
      const localResp = responsesRef.current[pos];
      const bufEntry = buffer[String(pos)];
      const localAnswerMs = (localResp ?? bufEntry)?.answerUpdatedAtMs ?? null;
      const localSelection = localResp
        ? normalizeSelectedOptionIds(
            localResp.selectedOptionIds,
            localResp.selectedOptionId,
            orderedOptionIds
          )
        : normalizeSelectedOptionIds(
            bufEntry?.selectedOptionIds,
            bufEntry?.selectedOptionId,
            orderedOptionIds
          );
      const serverConfirmed =
        serverConfirmedOptionIdsRef.current[pos] !== undefined
          ? serverConfirmedOptionIdsRef.current[pos]
          : normalizeSelectedOptionIds(
              bufEntry?.serverConfirmedOptionIds,
              bufEntry?.serverConfirmedOptionId,
              orderedOptionIds
            );
      const diffKind = classifyUnsavedAnswerForPosition({
        localSelection,
        serverConfirmedSelection: serverConfirmed,
        hasUncertainSave: hasUncertainAnswerSave(uncertainAnswerSavesRef.current, pos, bufEntry),
      });

      // Recorded even when it matches the last answer the server reported: another device may
      // have replaced that one. The results page compares each entry with what was graded.
      snapshotEntries.push(
        isMultiResponse
          ? {
              itemPosition: pos,
              selectedOptionId: localSelection?.[0] ?? null,
              selectedOptionIds: localSelection,
              answerUpdatedAtMs: localAnswerMs,
            }
          : {
              itemPosition: pos,
              selectedOptionId: localSelection?.[0] ?? null,
              answerUpdatedAtMs: localAnswerMs,
            }
      );

      if (diffKind === 'blank') {
        blankNumbers.push(pos + 1);
      } else if (diffKind === 'earlier') {
        earlierNumbers.push(pos + 1);
      } else if (diffKind === 'unsure') {
        unsureNumbers.push(pos + 1);
        if (isOnlyAnswerSent(pos, serverConfirmed, localAnswerMs)) {
          onlyAnswerSentNumbers.push(pos + 1);
        }
      }
    }

    // With the graded answers known, the note and the bar are final and replace earlier guesses.
    if (gradedItems) {
      const ungraded = listUngradedAnswers(
        readAttemptExpiredUnsavedAnswers(learnerId, attemptId),
        snapshotEntries,
        gradedItems
      );
      expiredUnsavedCapturedRef.current = true;
      writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, ungraded);
      const named = computeResultsExpiredUnsavedDiff(
        ungraded,
        gradedItems.map((item) => ({ itemPosition: item.itemPosition, ...item.response }))
      );
      setExpiredUnsavedBannerText(
        named.sentence === null
          ? null
          : formatTimeUpBannerText(named.blankNumbers, named.earlierNumbers)
      );
      return;
    }

    if (snapshotEntries.length > 0) {
      expiredUnsavedCapturedRef.current = true;
      writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, snapshotEntries);
    }
    if (blankNumbers.length > 0 || earlierNumbers.length > 0 || unsureNumbers.length > 0) {
      const named = keepPicturedMockText(
        { blankNumbers, earlierNumbers, unsureNumbers },
        onlyAnswerSentNumbers
      );
      setExpiredUnsavedBannerText(
        formatTimeUpBannerText(named.blankNumbers, named.earlierNumbers, named.unsureNumbers)
      );
    }
  }, [attemptId, isOnlyAnswerSent, learnerId]);

  const markEndedElsewhere = useCallback(
    (reason: 'submitted' | 'abandoned', href: string) => {
      clearAllSaveRetryTimers();
      stopSubmitNoReplyPolling();
      if (expiryRetryTimeoutRef.current !== null) {
        clearTimeout(expiryRetryTimeoutRef.current);
        expiryRetryTimeoutRef.current = null;
      }
      submitAttemptTokenRef.current += 1;
      setSavingForSubmit(false);
      setShowBlockedSubmitBox(false);
      setReviewLoading(false);
      menuPanelRef.current?.hidePopover();
      setAbandonDialogOpen(false);
      pendingAnswerPositionsRef.current = [];
      pendingFlagPositionsRef.current = [];
      setPendingAnswerPositions([]);
      setPendingFlagPositions([]);
      setFailedAnswerPositions([]);
      setFailedFlagPositions([]);
      setEndedElsewhere({ reason, href });
    },
    [clearAllSaveRetryTimers, stopSubmitNoReplyPolling]
  );

  const isFlatMock = !initialAttempt.scenarios || initialAttempt.scenarios.length === 0;

  // Build ordered Scenario groups preserving Scenario order (1..4) and within-Scenario item order (1..15).
  // Flat Mock Exams have zero Scenarios and never create a synthetic "General Items" group.
  const scenarioGroups = useMemo<ScenarioGroup[]>(() => {
    if (isFlatMock) {
      return [];
    }

    const scenariosList: AttemptScenarioDTO[] = [...(initialAttempt.scenarios ?? [])].sort(
      (a, b) => a.displayOrder - b.displayOrder
    );
    const itemsByScenario = new Map<string, AttemptItemDTO[]>();

    for (const item of items) {
      if (item.scenarioId) {
        const list = itemsByScenario.get(item.scenarioId) ?? [];
        list.push(item);
        itemsByScenario.set(item.scenarioId, list);
      }
    }

    const groups: ScenarioGroup[] = [];
    for (let idx = 0; idx < scenariosList.length; idx += 1) {
      const sc = scenariosList[idx];
      const scItems = itemsByScenario.get(sc.scenarioId) ?? [];
      if (scItems.length > 0 || scenariosList.length > 0) {
        groups.push({
          scenarioId: sc.scenarioId,
          scenarioNumber: idx + 1,
          title: sc.title,
          archetype: sc.archetype,
          bodyMarkdown: sc.bodyMarkdown,
          artifacts: sc.artifacts,
          items: scItems,
        });
      }
    }

    for (const [scId, scItems] of itemsByScenario.entries()) {
      if (!groups.some((g) => g.scenarioId === scId)) {
        groups.push({
          scenarioId: scId,
          scenarioNumber: groups.length + 1,
          title: `Scenario ${groups.length + 1}`,
          archetype: '',
          bodyMarkdown: '',
          artifacts: [],
          items: scItems,
        });
      }
    }

    return groups;
  }, [initialAttempt.scenarios, isFlatMock, items]);

  const totalQuestions = items.length;
  const currentItem = items[currentPosition] ?? items[0];
  const currentScenarioGroup = useMemo(() => {
    if (isFlatMock) return null;
    if (!currentItem) return scenarioGroups[0] ?? null;
    return (
      scenarioGroups.find((g) => g.scenarioId === currentItem.scenarioId) ??
      scenarioGroups[0] ??
      null
    );
  }, [currentItem, isFlatMock, scenarioGroups]);

  const currentScenarioId = currentScenarioGroup?.scenarioId ?? 'flat';
  const currentScenarioShortName = currentScenarioGroup
    ? resolveScenarioShortNameOrNull({
        archetype: currentScenarioGroup.archetype,
        title: currentScenarioGroup.title,
      })
    : null;
  const withinScenarioIndex = useMemo(() => {
    if (!currentScenarioGroup || !currentItem) return 0;
    const idx = currentScenarioGroup.items.findIndex(
      (i) => i.itemPosition === currentItem.itemPosition
    );
    return idx >= 0 ? idx : 0;
  }, [currentScenarioGroup, currentItem]);

  const saveCurrentScenarioScroll = useCallback(() => {
    if (isFlatMock) return;
    if (scenarioPaneRef.current && (isDesktopSplit || mobileTab === 'scenario')) {
      scenarioScrollByIdRef.current[currentScenarioId] = scenarioPaneRef.current.scrollTop;
    }
  }, [currentScenarioId, isDesktopSplit, isFlatMock, mobileTab]);

  // Restore saved scroll position synchronously whenever switching Scenario, mobile tabs, or returning from Review.
  useLayoutEffect(() => {
    if (isFlatMock || mode !== 'question') return;
    const shouldRestoreMobileWindow = pendingMobileTabScrollRef.current;
    pendingMobileTabScrollRef.current = false;

    if (scenarioPaneRef.current && (isDesktopSplit || mobileTab === 'scenario')) {
      const targetScroll = scenarioScrollByIdRef.current[currentScenarioId] ?? 0;
      suppressScenarioScrollSaveRef.current = true;
      scenarioPaneRef.current.scrollTop = targetScroll;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          suppressScenarioScrollSaveRef.current = false;
        });
      } else {
        suppressScenarioScrollSaveRef.current = false;
      }
    }

    if (mobileTab === 'scenario') {
      if (
        shouldRestoreMobileWindow &&
        !isDesktopSplit &&
        typeof window !== 'undefined' &&
        typeof window.scrollTo === 'function'
      ) {
        window.scrollTo({
          top: scenarioWindowScrollByIdRef.current[currentScenarioId] ?? 0,
          behavior: 'auto',
        });
      }
    } else if (mobileTab === 'question') {
      if (questionPaneRef.current) {
        questionPaneRef.current.scrollTop = questionScrollRef.current;
      }
      if (
        shouldRestoreMobileWindow &&
        !isDesktopSplit &&
        typeof window !== 'undefined' &&
        typeof window.scrollTo === 'function'
      ) {
        window.scrollTo({
          top: questionWindowScrollRef.current,
          behavior: 'auto',
        });
      }
    }
  }, [mode, mobileTab, currentScenarioId, questionScrollResetKey, isDesktopSplit, isFlatMock]);

  // On question navigation or Back to questions, scroll back to top of the question and move keyboard focus to the heading
  useEffect(() => {
    if (mode !== 'question' || !pendingQuestionFocusRef.current) return;
    pendingQuestionFocusRef.current = false;
    const scrollToTop = () => {
      if (questionPaneRef.current) {
        if (typeof questionPaneRef.current.scrollTo === 'function') {
          questionPaneRef.current.scrollTo({ top: 0, behavior: 'auto' });
        } else {
          questionPaneRef.current.scrollTop = 0;
        }
      }
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    };
    scrollToTop();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(scrollToTop);
    }
    if (typeof questionHeadingRef.current?.focus === 'function') {
      questionHeadingRef.current.focus({ preventScroll: true });
    }
  }, [currentPosition, mode, questionScrollResetKey]);

  // After Review & submit, move keyboard focus to the Review heading (#151)
  useEffect(() => {
    if (mode !== 'review' || !pendingReviewFocusRef.current) return;
    pendingReviewFocusRef.current = false;
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    if (typeof reviewHeadingRef.current?.focus === 'function') {
      reviewHeadingRef.current.focus({ preventScroll: true });
    }
  }, [mode]);

  // Keep blocked-submit / submit-error boxes in view right above the Submit button at both laptop sizes
  useEffect(() => {
    if (mode !== 'review') return;
    if (!showBlockedSubmitBox && !submitError) return;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        submitFeedbackRef.current?.scrollIntoView({ block: 'nearest' });
      });
    }
  }, [mode, showBlockedSubmitBox, submitError, submitFeedbackScrollNonce]);

  const handleSelectMobileTab = useCallback(
    (nextTab: MobileTab) => {
      if (nextTab === mobileTab) return;
      const currentWindowY =
        typeof window !== 'undefined' && typeof window.scrollY === 'number'
          ? window.scrollY
          : 0;
      if (mobileTab === 'scenario') {
        if (scenarioPaneRef.current) {
          scenarioScrollByIdRef.current[currentScenarioId] = scenarioPaneRef.current.scrollTop;
        }
        if (!isDesktopSplit) {
          scenarioWindowScrollByIdRef.current[currentScenarioId] = currentWindowY;
        }
      } else if (mobileTab === 'question') {
        if (questionPaneRef.current) {
          questionScrollRef.current = questionPaneRef.current.scrollTop;
        }
        if (!isDesktopSplit) {
          questionWindowScrollRef.current = currentWindowY;
        }
      }
      pendingMobileTabScrollRef.current = true;
      setMobileTab(nextTab);
    },
    [mobileTab, currentScenarioId, isDesktopSplit]
  );

  const handleMobileTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      let next: MobileTab | null = null;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        next = mobileTab === 'scenario' ? 'question' : 'scenario';
      } else if (e.key === 'Home') {
        next = 'scenario';
      } else if (e.key === 'End') {
        next = 'question';
      }
      if (!next) return;
      e.preventDefault();
      handleSelectMobileTab(next);
      (next === 'scenario' ? scenarioTabRef : questionTabRef).current?.focus();
    },
    [handleSelectMobileTab, mobileTab]
  );

  const clearExpiryRetryTimer = useCallback(() => {
    if (expiryRetryTimeoutRef.current !== null) {
      clearTimeout(expiryRetryTimeoutRef.current);
      expiryRetryTimeoutRef.current = null;
    }
  }, []);

  const clearVerifyTimers = useCallback(() => {
    if (verifyTimeoutRef.current !== null) {
      clearTimeout(verifyTimeoutRef.current);
      verifyTimeoutRef.current = null;
    }
    if (verifyAbortRef.current) {
      verifyAbortRef.current.abort();
      verifyAbortRef.current = null;
    }
  }, []);

  const clearPendingReplaceTimer = useCallback(() => {
    if (pendingReplaceTimerRef.current !== null) {
      clearTimeout(pendingReplaceTimerRef.current);
      pendingReplaceTimerRef.current = null;
    }
  }, []);

  const replaceOutOfAttempt = useCallback(
    (targetUrl: string) => {
      if (redirectedRef.current) return;
      redirectedRef.current = true;
      clearAllSaveRetryTimers();
      stopSubmitNoReplyPolling();
      clearExpiryRetryTimer();
      clearVerifyTimers();
      clearAttemptOfflineBuffer(learnerId, attemptId);
      clearAttemptLocalState(learnerId, attemptId);

      if (
        hasPushedQuestionEntryBeforeReview(attemptId) &&
        typeof window !== 'undefined' &&
        typeof window.history?.back === 'function'
      ) {
        pendingReplaceUrlRef.current = targetUrl;
        clearPendingReplaceTimer();
        pendingReplaceTimerRef.current = setTimeout(() => {
          pendingReplaceTimerRef.current = null;
          if (pendingReplaceUrlRef.current) {
            const url = pendingReplaceUrlRef.current;
            pendingReplaceUrlRef.current = null;
            router.replace(url);
          }
        }, 150);
        window.history.back();
        return;
      }

      router.replace(targetUrl);
    },
    [
      attemptId,
      clearAllSaveRetryTimers,
      clearExpiryRetryTimer,
      clearPendingReplaceTimer,
      clearVerifyTimers,
      learnerId,
      router,
      stopSubmitNoReplyPolling,
    ]
  );

  const navigateToResults = useCallback(
    (resultsUrl?: string) => {
      replaceOutOfAttempt(resultsUrl || resultsPath);
    },
    [replaceOutOfAttempt, resultsPath]
  );

  const syncAttemptRef = useRef<
    (
      triggeredByExpiry?: boolean,
      options?: { blocking?: boolean; redirectOnEnded?: boolean }
    ) => Promise<void>
  >(async () => {});

  const scheduleExpiryRetry = useCallback(
    (delayMs: number) => {
      clearExpiryRetryTimer();
      if (!isMountedRef.current || redirectedRef.current || endedElsewhereRef.current) return;
      expiryRetryTimeoutRef.current = setTimeout(() => {
        expiryRetryTimeoutRef.current = null;
        if (!isMountedRef.current || redirectedRef.current || endedElsewhereRef.current) return;
        void syncAttemptRef.current(true);
      }, delayMs);
    },
    [clearExpiryRetryTimer]
  );

  const syncAttemptWithServer = useCallback(
    async (
      triggeredByExpiry = false,
      options?: { blocking?: boolean; redirectOnEnded?: boolean }
    ) => {
      const blocking = Boolean(options?.blocking) && !triggeredByExpiry;
      const redirectOnEnded = options?.redirectOnEnded ?? (blocking || triggeredByExpiry);
      if (!isMountedRef.current || redirectedRef.current) return;

      let verifyToken = verifyTokenRef.current;
      let verifyController: AbortController | null = null;

      if (blocking) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          clearVerifyTimers();
          setIsVerifying(false);
          return;
        }
        clearVerifyTimers();
        verifyToken = verifyTokenRef.current + 1;
        verifyTokenRef.current = verifyToken;
        verifyController = new AbortController();
        verifyAbortRef.current = verifyController;
        setIsVerifying(true);
        verifyTimeoutRef.current = setTimeout(() => {
          verifyTimeoutRef.current = null;
          if (verifyAbortRef.current === verifyController) {
            verifyAbortRef.current = null;
          }
          verifyController?.abort();
          if (
            isMountedRef.current &&
            verifyTokenRef.current === verifyToken &&
            !redirectedRef.current
          ) {
            setIsVerifying(false);
          }
        }, VERIFY_TIMEOUT_MS);
      }

      const unlockVerifyIfCurrent = () => {
        if (!blocking) return;
        if (verifyTimeoutRef.current !== null && verifyTokenRef.current === verifyToken) {
          clearTimeout(verifyTimeoutRef.current);
          verifyTimeoutRef.current = null;
        }
        if (
          isMountedRef.current &&
          verifyTokenRef.current === verifyToken &&
          !redirectedRef.current
        ) {
          setIsVerifying(false);
        }
      };

      if (triggeredByExpiry) {
        if (expirySyncInFlightRef.current) return;
        expirySyncInFlightRef.current = true;
        clearExpiryRetryTimer();
        setExpirySyncing(true);
      }

      let signal: AbortSignal;
      if (verifyController) {
        signal = verifyController.signal;
      } else {
        let abortController = expiryAbortRef.current;
        if (!abortController || abortController.signal.aborted) {
          abortController = new AbortController();
          expiryAbortRef.current = abortController;
        }
        signal = abortController.signal;
      }

      try {
        const sentAtMs = Date.now();
        const res = await fetchWithTimeout(
          `/api/attempts/${encodeURIComponent(attemptId)}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
            signal,
          },
          blocking ? VERIFY_TIMEOUT_MS : TEST_REQUEST_TIMEOUT_MS
        );

        if (!isMountedRef.current || signal.aborted) return;

        if (res.status === 401) {
          setSessionExpired(true);
          if (triggeredByExpiry) {
            setExpirySyncError('Your session expired. Sign in to open your results.');
            if (!redirectedRef.current) {
              redirectedRef.current = true;
              clearExpiryRetryTimer();
              router.push(signInResultsHref);
            }
          } else {
            unlockVerifyIfCurrent();
          }
          return;
        }

        if (!res.ok) {
          if (triggeredByExpiry) {
            const errBody = await res.json().catch(() => null);
            if (!isMountedRef.current || signal.aborted) return;
            if (res.status === 429 || res.status >= 500) {
              setExpirySyncError(
                extractClientErrorMessage(
                  errBody,
                  'Could not reach the server to open your results yet. Retrying automatically…',
                  res.status
                )
              );
              const delayMs = computeExpiryRetryDelayMs(
                expiryRetryAttemptRef.current,
                res.headers.get('retry-after')
              );
              expiryRetryAttemptRef.current += 1;
              scheduleExpiryRetry(delayMs);
            } else {
              setExpirySyncError(
                extractClientErrorMessage(
                  errBody,
                  'Could not open your results automatically.',
                  res.status
                )
              );
            }
          } else {
            unlockVerifyIfCurrent();
          }
          return;
        }

        const fresh = (await res.json()) as ActiveAttemptDetailDTO;
        if (!isMountedRef.current || signal.aborted) return;

        setSessionExpired(false);
        setExpirySyncError(null);
        expiryRetryAttemptRef.current = 0;

        if (fresh.status === 'expired') {
          captureExpiredUnsavedSnapshot(fresh.items);
          setExpiredLock(true);
          navigateToResults(fresh.resultsUrl);
          return;
        }

        if (fresh.status === 'submitted') {
          if (redirectOnEnded || submitNoReplyPollingRef.current) {
            navigateToResults(fresh.resultsUrl);
          } else {
            unlockVerifyIfCurrent();
            markEndedElsewhere('submitted', fresh.resultsUrl || resultsPath);
          }
          return;
        }

        if (fresh.status === 'abandoned') {
          if (redirectOnEnded) {
            replaceOutOfAttempt(fresh.returnUrl || fallbackReturnUrl);
          } else {
            unlockVerifyIfCurrent();
            markEndedElsewhere('abandoned', fresh.returnUrl || fallbackReturnUrl);
          }
          return;
        }

        // Merge authoritative server responses across tabs/devices
        const merged = mergeServerItemsIntoResponses(
          responsesRef.current,
          fresh.items,
          learnerId,
          attemptId,
          uncertainAnswerSavesRef.current,
          serverAnswerTimesRef.current
        );
        for (const [posStr, ids] of Object.entries(merged.serverConfirmedOptionIds)) {
          serverConfirmedOptionIdsRef.current[Number(posStr)] = ids;
        }
        if (merged.changed) {
          responsesRef.current = merged.next;
          setResponses(merged.next);
        }
        if (merged.confirmedAnswerPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedAnswerPositions);
          removePendingPositionsBatch('answer', merged.confirmedAnswerPositions);
          setFailedAnswerPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
          for (const pos of merged.confirmedAnswerPositions) {
            clearRetryForKey(`answer:${pos}`);
          }
        }
        if (merged.confirmedFlagPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedFlagPositions);
          removePendingPositionsBatch('flag', merged.confirmedFlagPositions);
          setFailedFlagPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
          for (const pos of merged.confirmedFlagPositions) {
            clearRetryForKey(`flag:${pos}`);
          }
        }
        sendUnsavedAnswers(merged.unsavedAnswerPositions);

        if (!hasLocalPositionRef.current) {
          const serverPos = resolveLastTouchedItemPosition(fresh.items);
          setCurrentPosition(serverPos);
          currentPositionRef.current = serverPos;
        }

        let nextExpiresAtMs = expiresAtMsRef.current;
        if (fresh.expiresAt && Number.isFinite(Date.parse(fresh.expiresAt))) {
          nextExpiresAtMs = Date.parse(fresh.expiresAt);
          expiresAtMsRef.current = nextExpiresAtMs;
        }
        syncServerClock(fresh.serverNow, sentAtMs);
        const nextServerOffsetMs = serverOffsetMsRef.current;
        setTimerClock({ expiresAtMs: nextExpiresAtMs, serverOffsetMs: nextServerOffsetMs });
        writeAttemptLocalState(learnerId, attemptId, {
          expiresAtMs: nextExpiresAtMs,
          serverOffsetMs: nextServerOffsetMs,
        });

        const nextRem = computeRemainingSeconds();
        if (nextRem <= 0) {
          captureExpiredUnsavedSnapshot();
          setExpiredLock(true);
          scheduleExpiryRetry(400);
        } else {
          if (triggeredByExpiry) {
            setExpiredLock(false);
          }
          unlockVerifyIfCurrent();
        }
      } catch (err) {
        if (!isMountedRef.current || signal.aborted) {
          return;
        }
        if (triggeredByExpiry) {
          if (!isAbortError(err) || !signal.aborted) {
            setExpirySyncError(
              'Could not reach the server to open your results yet. Retrying automatically…'
            );
            const delayMs = computeExpiryRetryDelayMs(expiryRetryAttemptRef.current, null);
            expiryRetryAttemptRef.current += 1;
            scheduleExpiryRetry(delayMs);
          }
        } else {
          unlockVerifyIfCurrent();
        }
      } finally {
        if (triggeredByExpiry && !signal.aborted) {
          expirySyncInFlightRef.current = false;
          if (isMountedRef.current) {
            setExpirySyncing(false);
          }
        }
      }
    },
    [
      attemptId,
      captureExpiredUnsavedSnapshot,
      clearExpiryRetryTimer,
      clearRetryForKey,
      clearVerifyTimers,
      computeRemainingSeconds,
      fallbackReturnUrl,
      learnerId,
      markEndedElsewhere,
      navigateToResults,
      replaceOutOfAttempt,
      resultsPath,
      router,
      scheduleExpiryRetry,
      sendUnsavedAnswers,
      syncServerClock,
      signInResultsHref,
    ]
  );
  syncAttemptRef.current = syncAttemptWithServer;

  // StrictMode-safe mount/unmount lifecycle
  useLayoutEffect(() => {
    isMountedRef.current = true;
    expiryAbortRef.current = new AbortController();
    return () => {
      isMountedRef.current = false;
      expiryAbortRef.current?.abort();
      expiryAbortRef.current = null;
      expirySyncInFlightRef.current = false;
      clearAllSaveRetryTimers();
      clearExpiryRetryTimer();
      clearVerifyTimers();
      clearPendingReplaceTimer();
      if (submitPollTimerRef.current !== null) {
        clearTimeout(submitPollTimerRef.current);
        submitPollTimerRef.current = null;
      }
    };
  }, [
    clearAllSaveRetryTimers,
    clearExpiryRetryTimer,
    clearPendingReplaceTimer,
    clearVerifyTimers,
  ]);

  // Single authoritative expiry-sync trigger whenever expiredLock is active
  useEffect(() => {
    if (expiredLock) {
      clearAllSaveRetryTimers();
      stopSubmitNoReplyPolling();
      captureExpiredUnsavedSnapshot();
      void syncAttemptWithServer(true);
    }
  }, [
    captureExpiredUnsavedSnapshot,
    clearAllSaveRetryTimers,
    expiredLock,
    stopSubmitNoReplyPolling,
    syncAttemptWithServer,
  ]);

  const handleTimerExpired = useCallback(() => {
    if (endedElsewhereRef.current) return;
    clearAllSaveRetryTimers();
    captureExpiredUnsavedSnapshot();
    setExpiredLock(true);
  }, [captureExpiredUnsavedSnapshot, clearAllSaveRetryTimers]);

  const scheduleRetryForKey = useCallback((itemPosition: number, kind: 'answer' | 'flag') => {
    if (
      !isMountedRef.current ||
      redirectedRef.current ||
      expiredLockRef.current ||
      endedElsewhereRef.current
    ) {
      return;
    }
    const key = `${kind}:${itemPosition}`;
    const existingTimer = retryTimersRef.current.get(key);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
    }
    const attemptIndex = retryAttemptsRef.current.get(key) ?? 0;
    retryAttemptsRef.current.set(key, attemptIndex + 1);
    const delayMs = computeSaveRetryDelayMs(attemptIndex);

    const timerId = setTimeout(() => {
      retryTimersRef.current.delete(key);
      if (
        !isMountedRef.current ||
        redirectedRef.current ||
        expiredLockRef.current ||
        endedElsewhereRef.current
      ) {
        return;
      }
      void retrySinglePendingRef.current(itemPosition, kind, { force: false });
    }, delayMs);
    retryTimersRef.current.set(key, timerId);
  }, []);

  const persistSingleMutation = useCallback(
    (
      itemPosition: number,
      kind: 'answer' | 'flag',
      payload: {
        selectedOptionId?: string | null;
        selectedOptionIds?: string[] | null;
        isMultiResponse?: boolean;
        flagged?: boolean;
        sequenceRev: number;
        answerUpdatedAtMs?: number | null;
        flagUpdatedAtMs?: number | null;
      }
    ): Promise<boolean> => {
      const key = `${kind}:${itemPosition}`;
      const orderedOptionIds = itemByPositionRef.current
        .get(itemPosition)
        ?.options.map((o) => o.optionId);

      let run!: Promise<boolean>;
      run = (async (): Promise<boolean> => {
        if (
          !isMountedRef.current ||
          redirectedRef.current ||
          expiredLockRef.current ||
          endedElsewhereRef.current
        ) {
          return false;
        }

        setInFlightCount((c) => c + 1);
        try {
          const requestBody = buildSaveResponseRequestBody(kind, payload, orderedOptionIds);
          if (kind === 'answer' && typeof payload.answerUpdatedAtMs === 'number') {
            trackSentAnswer(
              uncertainAnswerSavesRef.current,
              learnerId,
              attemptId,
              itemPosition,
              payload.answerUpdatedAtMs
            );
          }

          const sentAtMs = Date.now();
          const res = await fetchWithTimeout(
            `/api/attempts/${encodeURIComponent(attemptId)}/responses/${itemPosition}`,
            {
              method: 'PUT',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(requestBody),
            },
            TEST_REQUEST_TIMEOUT_MS
          );

          if (!isMountedRef.current || redirectedRef.current) return false;

          if (res.status === 401) {
            setSessionExpired(true);
            addPendingPosition(kind, itemPosition);
            if (kind === 'answer') {
              setFailedAnswerPositions((prev) => addSortedUnique(prev, itemPosition));
            } else {
              setFailedFlagPositions((prev) => addSortedUnique(prev, itemPosition));
            }
            return false;
          }

          if (res.status === 409) {
            const errBody = (await res.json().catch(() => null)) as { error?: unknown } | null;
            if (errBody?.error === 'attempt_expired') {
              clearAllSaveRetryTimers();
              captureExpiredUnsavedSnapshot();
              setExpiredLock(true);
              return false;
            }
            if (errBody?.error === 'attempt_not_in_progress') {
              clearAllSaveRetryTimers();
              void syncAttemptWithServer(false, { blocking: false, redirectOnEnded: false });
              return false;
            }
          }

          if (!res.ok) {
            const latest = responsesRef.current[itemPosition];
            if (
              kind === 'answer' &&
              typeof payload.answerUpdatedAtMs === 'number' &&
              typeof latest?.answerUpdatedAtMs === 'number' &&
              latest.answerUpdatedAtMs > payload.answerUpdatedAtMs
            ) {
              return true;
            }
            if (
              kind === 'flag' &&
              typeof payload.flagUpdatedAtMs === 'number' &&
              typeof latest?.flagUpdatedAtMs === 'number' &&
              latest.flagUpdatedAtMs > payload.flagUpdatedAtMs
            ) {
              return true;
            }
            addPendingPosition(kind, itemPosition);
            if (kind === 'answer') {
              setFailedAnswerPositions((prev) => addSortedUnique(prev, itemPosition));
            } else {
              setFailedFlagPositions((prev) => addSortedUnique(prev, itemPosition));
            }
            scheduleRetryForKey(itemPosition, kind);
            return false;
          }

          setSessionExpired(false);
          const saved = (await res.json()) as SaveResponseResultDTO;
          if (!isMountedRef.current || redirectedRef.current) return false;

          syncServerClock(saved.serverNow, sentAtMs);

          const reconciled = reconcileSavedResponse({
            learnerId,
            attemptId,
            itemPosition,
            payloadSequenceRev: payload.sequenceRev,
            saved,
            latestLocal: responsesRef.current[itemPosition],
            kind,
            sentAnswerUpdatedAtMs: payload.answerUpdatedAtMs ?? null,
            sentFlagUpdatedAtMs: payload.flagUpdatedAtMs ?? null,
            orderedOptionIds,
            uncertainSaves: uncertainAnswerSavesRef.current,
            serverAnswerTimes: serverAnswerTimesRef.current,
          });
          if (reconciled.serverAnswerIsNewest) {
            serverConfirmedOptionIdsRef.current[itemPosition] = normalizeSelectedOptionIds(
              saved.selectedOptionIds,
              saved.selectedOptionId,
              orderedOptionIds
            );
          }

          if (reconciled.shouldUpdateState) {
            setResponses((prev) => {
              const nextMap = {
                ...prev,
                [itemPosition]: reconciled.nextEntry,
              };
              responsesRef.current = nextMap;
              return nextMap;
            });
          }

          if (reconciled.shouldClearAnswerUnconfirmed) {
            removePendingPosition('answer', itemPosition);
            setFailedAnswerPositions((prev) => removeValue(prev, itemPosition));
            clearRetryForKey(`answer:${itemPosition}`);
          }
          if (reconciled.shouldClearFlagUnconfirmed) {
            removePendingPosition('flag', itemPosition);
            setFailedFlagPositions((prev) => removeValue(prev, itemPosition));
            clearRetryForKey(`flag:${itemPosition}`);
          }

          return kind === 'answer'
            ? reconciled.shouldClearAnswerUnconfirmed
            : reconciled.shouldClearFlagUnconfirmed;
        } catch {
          if (!isMountedRef.current || redirectedRef.current) return false;
          const latest = responsesRef.current[itemPosition];
          if (
            kind === 'answer' &&
            typeof payload.answerUpdatedAtMs === 'number' &&
            typeof latest?.answerUpdatedAtMs === 'number' &&
            latest.answerUpdatedAtMs > payload.answerUpdatedAtMs
          ) {
            return true;
          }
          if (
            kind === 'flag' &&
            typeof payload.flagUpdatedAtMs === 'number' &&
            typeof latest?.flagUpdatedAtMs === 'number' &&
            latest.flagUpdatedAtMs > payload.flagUpdatedAtMs
          ) {
            return true;
          }
          addPendingPosition(kind, itemPosition);
          if (kind === 'answer') {
            setFailedAnswerPositions((prev) => addSortedUnique(prev, itemPosition));
          } else {
            setFailedFlagPositions((prev) => addSortedUnique(prev, itemPosition));
          }
          scheduleRetryForKey(itemPosition, kind);
          return false;
        } finally {
          if (inFlightPromisesRef.current.get(key) === run) {
            inFlightPromisesRef.current.delete(key);
          }
          if (isMountedRef.current) {
            setInFlightCount((c) => Math.max(0, c - 1));
          }
        }
      })();

      inFlightPromisesRef.current.set(key, run);
      return run;
    },
    [
      attemptId,
      captureExpiredUnsavedSnapshot,
      clearAllSaveRetryTimers,
      clearRetryForKey,
      learnerId,
      scheduleRetryForKey,
      syncAttemptWithServer,
      syncServerClock,
    ]
  );

  const retrySinglePending = useCallback(
    async (
      itemPosition: number,
      kind: 'answer' | 'flag',
      options?: { force?: boolean }
    ): Promise<boolean> => {
      if (
        !isMountedRef.current ||
        redirectedRef.current ||
        expiredLockRef.current ||
        endedElsewhereRef.current
      ) {
        return false;
      }

      if (kind === 'answer' && !pendingAnswerPositionsRef.current.includes(itemPosition)) {
        return true;
      }
      if (kind === 'flag' && !pendingFlagPositionsRef.current.includes(itemPosition)) {
        return true;
      }

      if (!options?.force && typeof navigator !== 'undefined' && navigator.onLine === false) {
        scheduleRetryForKey(itemPosition, kind);
        return false;
      }

      const item = itemByPositionRef.current.get(itemPosition);
      const orderedOptionIds = item?.options.map((o) => o.optionId);
      const isMultiResponse = normalizePickCount(item?.pickCount) !== null;
      const latest = responsesRef.current[itemPosition];
      const buffered = readAttemptOfflineBuffer(learnerId, attemptId)[String(itemPosition)];
      const base = resolveBaseResponseForMutation(latest, buffered, orderedOptionIds);

      if (kind === 'answer') {
        const localSelection = normalizeSelectedOptionIds(
          base.selectedOptionIds,
          base.selectedOptionId,
          orderedOptionIds
        );
        return persistSingleMutation(itemPosition, 'answer', {
          selectedOptionId: localSelection?.[0] ?? null,
          ...(isMultiResponse ? { selectedOptionIds: localSelection, isMultiResponse: true } : {}),
          sequenceRev: Math.max(1, base.sequenceRev),
          answerUpdatedAtMs: base.answerUpdatedAtMs ?? allocateClickServerMs(),
        });
      }

      return persistSingleMutation(itemPosition, 'flag', {
        flagged: base.flagged,
        sequenceRev: Math.max(1, base.sequenceRev),
        flagUpdatedAtMs: base.flagUpdatedAtMs ?? allocateClickServerMs(),
      });
    },
    [
      allocateClickServerMs,
      attemptId,
      learnerId,
      persistSingleMutation,
      scheduleRetryForKey,
    ]
  );
  retrySinglePendingRef.current = retrySinglePending;

  const retryAllPendingNow = useCallback(
    async (options?: { force?: boolean }) => {
      if (expiredLockRef.current || endedElsewhereRef.current) return;
      const force = Boolean(options?.force);
      const ansPositions = [...pendingAnswerPositionsRef.current];
      const flagPositions = [...pendingFlagPositionsRef.current];

      const tasks: Promise<boolean>[] = [];
      for (const pos of ansPositions) {
        clearRetryForKey(`answer:${pos}`);
        tasks.push(retrySinglePending(pos, 'answer', { force }));
      }
      for (const pos of flagPositions) {
        clearRetryForKey(`flag:${pos}`);
        tasks.push(retrySinglePending(pos, 'flag', { force }));
      }
      await Promise.all(tasks);
    },
    [clearRetryForKey, retrySinglePending]
  );

  // Automatically hide the blocked-submit box once all pending answers are saved (never auto-submits!)
  useEffect(() => {
    if (showBlockedSubmitBox && pendingAnswerPositions.length === 0) {
      setShowBlockedSubmitBox(false);
    }
  }, [pendingAnswerPositions.length, showBlockedSubmitBox]);

  const openReviewScreenImmediate = useCallback(() => {
    if (modeRef.current === 'review' || expiredLockRef.current || endedElsewhereRef.current) return;
    saveCurrentScenarioScroll();
    menuPanelRef.current?.hidePopover();
    pendingReviewFocusRef.current = true;
    setMode('review');
    modeRef.current = 'review';
    hasLocalPositionRef.current = true;
    writeAttemptLocalState(learnerId, attemptId, {
      currentPosition: currentPositionRef.current,
      mode: 'review',
    });
    pushReviewHistoryEntry(attemptId);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [attemptId, learnerId, saveCurrentScenarioScroll]);

  const requestOpenReviewScreen = useCallback(
    async (e?: React.MouseEvent<HTMLButtonElement>) => {
      if (
        modeRef.current === 'review' ||
        reviewLoading ||
        expiredLockRef.current ||
        endedElsewhereRef.current
      ) {
        return;
      }
      if (reviewSwapGuardRef.current.isGuarded()) return;

      const rect = e?.currentTarget?.getBoundingClientRect?.();
      reviewClickSpotRef.current = rect
        ? {
            rect: {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
            },
            x: e && e.detail > 0 ? e.clientX : null,
            y: e && e.detail > 0 ? e.clientY : null,
          }
        : null;
      reviewSwapGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        openReviewScreenImmediate();
        return;
      }

    const token = reviewFetchTokenRef.current + 1;
    reviewFetchTokenRef.current = token;
    setReviewLoading(true);

    try {
      const sentAtMs = Date.now();
      const res = await fetchWithTimeout(
        `/api/attempts/${encodeURIComponent(attemptId)}`,
        {
          cache: 'no-store',
          credentials: 'same-origin',
        },
        REVIEW_FETCH_TIMEOUT_MS
      );
      if (!isMountedRef.current || redirectedRef.current || reviewFetchTokenRef.current !== token) {
        return;
      }
      if (res.status === 401) {
        setSessionExpired(true);
      } else if (res.ok) {
        setSessionExpired(false);
        const fresh = (await res.json()) as ActiveAttemptDetailDTO;
        if (!isMountedRef.current || redirectedRef.current || reviewFetchTokenRef.current !== token) {
          return;
        }
        if (fresh.status === 'expired') {
          captureExpiredUnsavedSnapshot();
          setExpiredLock(true);
          return;
        }
        if (fresh.status === 'submitted') {
          markEndedElsewhere('submitted', fresh.resultsUrl || resultsPath);
          return;
        }
        if (fresh.status === 'abandoned') {
          markEndedElsewhere('abandoned', fresh.returnUrl || fallbackReturnUrl);
          return;
        }

        const merged = mergeServerItemsIntoResponses(
          responsesRef.current,
          fresh.items,
          learnerId,
          attemptId,
          uncertainAnswerSavesRef.current,
          serverAnswerTimesRef.current
        );
        for (const [posStr, ids] of Object.entries(merged.serverConfirmedOptionIds)) {
          serverConfirmedOptionIdsRef.current[Number(posStr)] = ids;
        }
        if (merged.changed) {
          responsesRef.current = merged.next;
          setResponses(merged.next);
        }
        if (merged.confirmedAnswerPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedAnswerPositions);
          removePendingPositionsBatch('answer', merged.confirmedAnswerPositions);
          setFailedAnswerPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
          for (const pos of merged.confirmedAnswerPositions) {
            clearRetryForKey(`answer:${pos}`);
          }
        }
        if (merged.confirmedFlagPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedFlagPositions);
          removePendingPositionsBatch('flag', merged.confirmedFlagPositions);
          setFailedFlagPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
          for (const pos of merged.confirmedFlagPositions) {
            clearRetryForKey(`flag:${pos}`);
          }
        }
        sendUnsavedAnswers(merged.unsavedAnswerPositions);

        if (fresh.expiresAt && Number.isFinite(Date.parse(fresh.expiresAt))) {
          expiresAtMsRef.current = Date.parse(fresh.expiresAt);
        }
        syncServerClock(fresh.serverNow, sentAtMs);
        setTimerClock({
          expiresAtMs: expiresAtMsRef.current,
          serverOffsetMs: serverOffsetMsRef.current,
        });
      }
    } catch {
      // Offline or 5s timeout: open Review with device answers
    } finally {
      if (isMountedRef.current && reviewFetchTokenRef.current === token) {
        setReviewLoading(false);
        if (!redirectedRef.current && !expiredLockRef.current && !endedElsewhereRef.current) {
          openReviewScreenImmediate();
        }
      }
    }
  }, [
    attemptId,
    captureExpiredUnsavedSnapshot,
    clearRetryForKey,
    fallbackReturnUrl,
    learnerId,
    markEndedElsewhere,
    openReviewScreenImmediate,
    resultsPath,
    reviewLoading,
    sendUnsavedAnswers,
    syncServerClock,
  ]);

  const closeReviewToQuestion = useCallback(
    (targetPos?: number) => {
      if (expiredLockRef.current || endedElsewhereRef.current) return;
      cancelPendingSubmit();
      const nextPos =
        typeof targetPos === 'number'
          ? Math.max(0, Math.min(Math.max(0, totalQuestions - 1), targetPos))
          : currentPositionRef.current;
      const targetItem = items[nextPos];
      const questionNum = (targetItem?.itemPosition ?? nextPos) + 1;
      questionScrollRef.current = 0;
      questionWindowScrollRef.current = 0;
      pendingQuestionFocusRef.current = true;
      hasLocalPositionRef.current = true;
      if (questionPaneRef.current) {
        questionPaneRef.current.scrollTop = 0;
      }
      setCurrentPosition(nextPos);
      currentPositionRef.current = nextPos;
      setMobileTab('question');
      setQuestionAnnouncement(`Question ${questionNum} of ${totalQuestions}`);
      setQuestionScrollResetKey((k) => k + 1);
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: nextPos,
        mode: 'question',
      });

      if (
        hasPushedQuestionEntryBeforeReview(attemptId) &&
        typeof window !== 'undefined' &&
        typeof window.history?.back === 'function'
      ) {
        window.history.back();
        return;
      }

      clearReviewHashIfDirect(attemptId);
      setMode('question');
      modeRef.current = 'question';
    },
    [attemptId, cancelPendingSubmit, items, learnerId, totalQuestions]
  );

  // Jump to any question from review, navigator, or prev/next
  const jumpToQuestion = useCallback(
    (nextPos: number) => {
      if (expiredLockRef.current || endedElsewhereRef.current) return;
      const clamped = Math.max(0, Math.min(Math.max(0, totalQuestions - 1), nextPos));
      const targetItem = items[clamped];
      const questionNum = (targetItem?.itemPosition ?? clamped) + 1;
      saveCurrentScenarioScroll();
      questionScrollRef.current = 0;
      questionWindowScrollRef.current = 0;
      pendingQuestionFocusRef.current = true;
      hasLocalPositionRef.current = true;
      if (questionPaneRef.current) {
        questionPaneRef.current.scrollTop = 0;
      }
      setCurrentPosition(clamped);
      currentPositionRef.current = clamped;
      setMobileTab('question');
      setQuestionAnnouncement(`Question ${questionNum} of ${totalQuestions}`);
      setQuestionScrollResetKey((k) => k + 1);
      if (modeRef.current === 'review') {
        closeReviewToQuestion(clamped);
      } else {
        setMode('question');
        modeRef.current = 'question';
        writeAttemptLocalState(learnerId, attemptId, {
          currentPosition: clamped,
          mode: 'question',
        });
      }
    },
    [attemptId, closeReviewToQuestion, items, learnerId, saveCurrentScenarioScroll, totalQuestions]
  );

  const handleStepQuestionClick = useCallback(
    (delta: -1 | 1) => {
      if (prevNextGuardRef.current.isGuarded()) return;
      prevNextGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
      jumpToQuestion(currentPositionRef.current + delta);
    },
    [jumpToQuestion]
  );

  const handleRunnerClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest('dialog, [role="dialog"]')) {
      return;
    }
    if (!reviewSwapGuardRef.current.isGuarded()) {
      reviewClickSpotRef.current = null;
      return;
    }
    const spot = reviewClickSpotRef.current;
    if (!spot || e.detail <= 0) return;
    const pad = 12;
    const inRect =
      e.clientX >= spot.rect.left - pad &&
      e.clientX <= spot.rect.right + pad &&
      e.clientY >= spot.rect.top - pad &&
      e.clientY <= spot.rect.bottom + pad;
    const nearPoint =
      spot.x !== null &&
      spot.y !== null &&
      Math.hypot(e.clientX - spot.x, e.clientY - spot.y) <= 24;
    if (inRect || nearPoint) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  // Sync timer, responses, & ended status on window focus and visibilitychange
  useEffect(() => {
    const onFocus = () => {
      if (endedElsewhereRef.current) return;
      void syncAttemptWithServer(false, { blocking: false, redirectOnEnded: false });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !endedElsewhereRef.current) {
        void syncAttemptWithServer(false, { blocking: false, redirectOnEnded: false });
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncAttemptWithServer]);

  // Adopt cross-tab updates immediately via localStorage storage events
  useEffect(() => {
    const storageKey = getAttemptBufferStorageKey(learnerId, attemptId);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== storageKey || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        const merged = mergeStorageBufferIntoResponses(
          responsesRef.current,
          parsed as AttemptOfflineBuffer,
          items,
          uncertainAnswerSavesRef.current,
          serverAnswerTimesRef.current
        );
        for (const [posStr, ids] of Object.entries(merged.serverConfirmedOptionIds)) {
          serverConfirmedOptionIdsRef.current[Number(posStr)] = ids;
        }
        if (merged.changed) {
          responsesRef.current = merged.next;
          setResponses(merged.next);
        }
        if (merged.confirmedAnswerPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedAnswerPositions);
          removePendingPositionsBatch('answer', merged.confirmedAnswerPositions);
          setFailedAnswerPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
          for (const pos of merged.confirmedAnswerPositions) {
            clearRetryForKey(`answer:${pos}`);
          }
        }
        if (merged.confirmedFlagPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedFlagPositions);
          removePendingPositionsBatch('flag', merged.confirmedFlagPositions);
          setFailedFlagPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
          for (const pos of merged.confirmedFlagPositions) {
            clearRetryForKey(`flag:${pos}`);
          }
        }
      } catch {
        // Ignore malformed storage values
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [attemptId, clearRetryForKey, items, learnerId, removePendingPositionsBatch]);

  const hydrateFromDeviceStorage = useCallback(() => {
    const buffer = readAttemptOfflineBuffer(learnerId, attemptId);
    const hydrated = hydrateResponsesFromDeviceBuffer(
      responsesRef.current,
      items,
      buffer,
      uncertainAnswerSavesRef.current,
      serverAnswerTimesRef.current
    );
    for (const [posStr, ids] of Object.entries(hydrated.serverConfirmedOptionIds)) {
      serverConfirmedOptionIdsRef.current[Number(posStr)] = ids;
    }
    if (hydrated.changed) {
      responsesRef.current = hydrated.next;
      setResponses(hydrated.next);
    }
    if (hydrated.unconfirmedAnswerPositions.length > 0) {
      setPendingAnswerPositions(hydrated.unconfirmedAnswerPositions);
      pendingAnswerPositionsRef.current = hydrated.unconfirmedAnswerPositions;
      setFailedAnswerPositions(hydrated.unconfirmedAnswerPositions);
    }
    if (hydrated.unconfirmedFlagPositions.length > 0) {
      setPendingFlagPositions(hydrated.unconfirmedFlagPositions);
      pendingFlagPositionsRef.current = hydrated.unconfirmedFlagPositions;
      setFailedFlagPositions(hydrated.unconfirmedFlagPositions);
    }
    return (
      hydrated.unconfirmedAnswerPositions.length > 0 ||
      hydrated.unconfirmedFlagPositions.length > 0
    );
  }, [attemptId, items, learnerId]);

  const retryAllPendingNowRef = useRef(retryAllPendingNow);
  retryAllPendingNowRef.current = retryAllPendingNow;
  const hydrateFromDeviceStorageRef = useRef(hydrateFromDeviceStorage);
  hydrateFromDeviceStorageRef.current = hydrateFromDeviceStorage;
  const itemsLengthRef = useRef(items.length);
  itemsLengthRef.current = items.length;

  // Synchronously hydrate device answers, saved position/review mode, and server clock before first paint
  useLayoutEffect(() => {
    setIsOnline(typeof navigator === 'undefined' ? true : navigator.onLine !== false);

    if (isFreshStartRef.current === null) {
      isFreshStartRef.current = consumeAttemptFreshStart(attemptId);
    }

    const hasPendingOffline = hydrateFromDeviceStorageRef.current();

    const savedState = readAttemptLocalState(learnerId, attemptId);
    const reviewHashActive = isReviewHistoryActive();
    if (savedState) {
      hasLocalPositionRef.current = true;
      const clampedPos = Math.max(
        0,
        Math.min(
          Math.max(0, itemsLengthRef.current - 1),
          savedState.currentPosition ?? currentPositionRef.current
        )
      );
      setCurrentPosition(clampedPos);
      currentPositionRef.current = clampedPos;
      const restoredMode: RunnerMode = reviewHashActive ? 'review' : 'question';
      setMode(restoredMode);
      modeRef.current = restoredMode;

      serverOffsetMsRef.current = resolveStartOffsetMs(
        serverOffsetMsRef.current,
        pageServerNowRef.current,
        savedState
      );
      if (
        savedState.expiresAtMs !== null &&
        !isPageNewerThanSavedClock(pageServerNowRef.current, savedState)
      ) {
        expiresAtMsRef.current = savedState.expiresAtMs;
      }
      setTimerClock({
        expiresAtMs: expiresAtMsRef.current,
        serverOffsetMs: serverOffsetMsRef.current,
      });
    } else if (reviewHashActive) {
      setMode('review');
      modeRef.current = 'review';
    }
    writeAttemptLocalState(learnerId, attemptId, {
      ...(savedState
        ? {}
        : {
            currentPosition: currentPositionRef.current,
            mode: reviewHashActive ? 'review' : 'question',
          }),
      expiresAtMs: expiresAtMsRef.current,
      serverOffsetMs: serverOffsetMsRef.current,
      serverNowMs: parseServerNowMs(pageServerNowRef.current),
    });

    if (!expiredLockRef.current && !isFreshStartRef.current) {
      void syncAttemptRef.current(false, { blocking: true, redirectOnEnded: true });
    }

    if (
      hasPendingOffline &&
      !expiredLockRef.current &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      void retryAllPendingNowRef.current({ force: false });
    }
  }, [attemptId, learnerId]);

  // Re-verify with blocking lock on bfcache restore (`pageshow` with persisted === true)
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      hydrateFromDeviceStorage();
      if (!expiredLock && !redirectedRef.current) {
        void syncAttemptWithServer(false, { blocking: true, redirectOnEnded: true });
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [expiredLock, hydrateFromDeviceStorage, syncAttemptWithServer]);

  // Poll server after Submit got no reply until it confirms submission
  useEffect(() => {
    if (!submitNoReplyPolling) return;

    const runCheck = async () => {
      if (!isMountedRef.current || redirectedRef.current || !submitNoReplyPollingRef.current) return;
      if (submitPollInFlightRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        scheduleNext();
        return;
      }
      submitPollInFlightRef.current = true;
      try {
        const res = await fetchWithTimeout(
          `/api/attempts/${encodeURIComponent(attemptId)}`,
          { cache: 'no-store', credentials: 'same-origin' },
          TEST_REQUEST_TIMEOUT_MS
        );
        if (!isMountedRef.current || redirectedRef.current || !submitNoReplyPollingRef.current) {
          return;
        }
        if (res.status === 401) {
          setSessionExpired(true);
          stopSubmitNoReplyPolling();
          return;
        }
        if (res.ok) {
          const fresh = (await res.json()) as ActiveAttemptDetailDTO;
          if (!isMountedRef.current || redirectedRef.current) return;
          if (fresh.status === 'submitted' || fresh.status === 'expired') {
            stopSubmitNoReplyPolling();
            navigateToResults(fresh.resultsUrl);
            return;
          }
          if (fresh.status === 'abandoned') {
            stopSubmitNoReplyPolling();
            markEndedElsewhere('abandoned', fresh.returnUrl || fallbackReturnUrl);
            return;
          }
        }
        scheduleNext();
      } catch {
        scheduleNext();
      } finally {
        submitPollInFlightRef.current = false;
      }
    };

    const scheduleNext = () => {
      if (submitPollTimerRef.current !== null) {
        clearTimeout(submitPollTimerRef.current);
      }
      if (!isMountedRef.current || redirectedRef.current || !submitNoReplyPollingRef.current) return;
      const delayMs = computeSaveRetryDelayMs(submitPollAttemptRef.current);
      submitPollAttemptRef.current += 1;
      submitPollTimerRef.current = setTimeout(() => {
        submitPollTimerRef.current = null;
        void runCheck();
      }, delayMs);
    };

    submitPollAttemptRef.current = 0;
    scheduleNext();

    const triggerNow = () => {
      if (!submitNoReplyPollingRef.current) return;
      if (submitPollTimerRef.current !== null) {
        clearTimeout(submitPollTimerRef.current);
        submitPollTimerRef.current = null;
      }
      submitPollAttemptRef.current = 0;
      void runCheck();
    };

    window.addEventListener('online', triggerNow);
    window.addEventListener('focus', triggerNow);
    return () => {
      window.removeEventListener('online', triggerNow);
      window.removeEventListener('focus', triggerNow);
      if (submitPollTimerRef.current !== null) {
        clearTimeout(submitPollTimerRef.current);
        submitPollTimerRef.current = null;
      }
    };
  }, [
    attemptId,
    fallbackReturnUrl,
    markEndedElsewhere,
    navigateToResults,
    stopSubmitNoReplyPolling,
    submitNoReplyPolling,
  ]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (expiredLockRef.current) {
        clearExpiryRetryTimer();
        expiryRetryAttemptRef.current = 0;
        void syncAttemptWithServer(true);
        return;
      }
      if (endedElsewhereRef.current) return;
      if (
        pendingAnswerPositionsRef.current.length > 0 ||
        pendingFlagPositionsRef.current.length > 0 ||
        getUnconfirmedAnswerOfflineEntries(learnerId, attemptId).length > 0 ||
        getUnconfirmedFlagOfflineEntries(learnerId, attemptId).length > 0
      ) {
        void retryAllPendingNow({ force: true });
      }
      void syncAttemptWithServer(false, { blocking: false, redirectOnEnded: false });
    };
    const handleOffline = () => {
      setIsOnline(false);
      if (isVerifyingRef.current) {
        clearVerifyTimers();
        setIsVerifying(false);
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [
    attemptId,
    clearExpiryRetryTimer,
    clearVerifyTimers,
    learnerId,
    retryAllPendingNow,
    syncAttemptWithServer,
  ]);

  // Sync Review screen Back/Forward and handle history replace on submit/abandon
  useEffect(() => {
    const onPopState = () => {
      if (pendingReplaceUrlRef.current) {
        const targetUrl = pendingReplaceUrlRef.current;
        pendingReplaceUrlRef.current = null;
        clearPendingReplaceTimer();
        pendingReplaceTimerRef.current = setTimeout(() => {
          pendingReplaceTimerRef.current = null;
          router.replace(targetUrl);
        }, 0);
        return;
      }
      const nextMode: RunnerMode = isReviewHistoryActive() ? 'review' : 'question';
      if (modeRef.current === 'review' && nextMode === 'question') {
        cancelPendingSubmit();
      }
      if (nextMode === 'review' && modeRef.current === 'question') {
        saveCurrentScenarioScroll();
      }
      setMode(nextMode);
      modeRef.current = nextMode;
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: currentPositionRef.current,
        mode: nextMode,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [
    attemptId,
    cancelPendingSubmit,
    clearPendingReplaceTimer,
    learnerId,
    router,
    saveCurrentScenarioScroll,
  ]);

  // Measure sticky header dynamically so desktop #mock-scenario-pane never overlaps alert banners
  useEffect(() => {
    const el = stickyHeaderRef.current;
    if (!el) return;
    const update = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) setStickyHeaderHeight(h);
    };
    update();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const closeAbandonDialog = useCallback(() => {
    setAbandonDialogOpen(false);
    setAbandonError(null);
  }, []);

  const applyLocalResponseMutation = useCallback(
    (
      itemPosition: number,
      mutation:
        | { kind: 'select_option'; optionId: string }
        | { kind: 'toggle_multi_option'; optionId: string }
        | { kind: 'toggle_flag' }
    ) => {
      if (expiredLockRef.current || isVerifyingRef.current || endedElsewhereRef.current) return;
      const item = itemByPositionRef.current.get(itemPosition);
      const orderedOptionIds = item?.options.map((o) => o.optionId) ?? [];
      const itemPickCount = normalizePickCount(item?.pickCount);
      const buffered = readAttemptOfflineBuffer(learnerId, attemptId)[String(itemPosition)];
      const base = resolveBaseResponseForMutation(
        responsesRef.current[itemPosition],
        buffered,
        orderedOptionIds
      );
      const clickServerMs = allocateClickServerMs(
        Math.max(base.answerUpdatedAtMs ?? 0, base.flagUpdatedAtMs ?? 0)
      );
      const nextRev = base.sequenceRev + 1;
      const nowIso = new Date().toISOString();
      const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      const serverConfirmed = serverConfirmedOptionIdsRef.current[itemPosition] ?? null;
      const canMatchServerOffline =
        offlineNow &&
        !hasUncertainAnswerSave(uncertainAnswerSavesRef.current, itemPosition, buffered);

      if (mutation.kind === 'select_option') {
        const nextSelection = normalizeSelectedOptionIds(
          [mutation.optionId],
          mutation.optionId,
          orderedOptionIds
        );
        const matchesServerWhileOffline =
          canMatchServerOffline && sameAnswer(nextSelection, serverConfirmed);
        const updated: AttemptResponseStateDTO = {
          selectedOptionId: mutation.optionId,
          selectedOptionIds: nextSelection,
          flagged: base.flagged,
          sequenceRev: nextRev,
          updatedAt: nowIso,
          answerUpdatedAtMs: clickServerMs,
          flagUpdatedAtMs: base.flagUpdatedAtMs ?? null,
        };

        setResponses((prev) => ({
          ...prev,
          [itemPosition]: updated,
        }));
        responsesRef.current = {
          ...responsesRef.current,
          [itemPosition]: updated,
        };

        const flagStillConfirmed = !pendingFlagPositionsRef.current.includes(itemPosition);
        writeAttemptOfflineEntry(learnerId, attemptId, {
          itemPosition,
          selectedOptionId: mutation.optionId,
          selectedOptionIds: nextSelection,
          flagged: base.flagged,
          sequenceRev: nextRev,
          updatedAt: nowIso,
          confirmed: false,
          answerUpdatedAtMs: clickServerMs,
          flagUpdatedAtMs: base.flagUpdatedAtMs ?? null,
          answerConfirmed: false,
          flagConfirmed: flagStillConfirmed,
          serverConfirmedOptionId: serverConfirmed?.[0] ?? null,
          serverConfirmedOptionIds: serverConfirmed,
        });

        clearRetryForKey(`answer:${itemPosition}`);
        if (matchesServerWhileOffline) {
          setIsOnline(false);
          removePendingPosition('answer', itemPosition);
          setFailedAnswerPositions((prev) => removeValue(prev, itemPosition));
          return;
        }

        setPendingAnswerPositions((prev) => {
          const next = addSortedUnique(prev, itemPosition);
          pendingAnswerPositionsRef.current = next;
          return next;
        });

        if (offlineNow) {
          setIsOnline(false);
          setFailedAnswerPositions((prev) => addSortedUnique(prev, itemPosition));
          scheduleRetryForKey(itemPosition, 'answer');
          return;
        }

        void persistSingleMutation(itemPosition, 'answer', {
          selectedOptionId: mutation.optionId,
          sequenceRev: nextRev,
          answerUpdatedAtMs: clickServerMs,
        });
        return;
      }

      if (mutation.kind === 'toggle_multi_option') {
        if (itemPickCount === null) return;
        const currentSelection = normalizeSelectedOptionIds(
          base.selectedOptionIds,
          base.selectedOptionId,
          orderedOptionIds
        );
        const nextSelection = toggleMultipleResponseOption(
          currentSelection,
          mutation.optionId,
          orderedOptionIds,
          itemPickCount
        );
        if (sameAnswer(currentSelection, nextSelection)) return;

        const nextSelectedOptionId = nextSelection?.[0] ?? null;
        const matchesServerWhileOffline =
          canMatchServerOffline && sameAnswer(nextSelection, serverConfirmed);
        const updated: AttemptResponseStateDTO = {
          selectedOptionId: nextSelectedOptionId,
          selectedOptionIds: nextSelection,
          flagged: base.flagged,
          sequenceRev: nextRev,
          updatedAt: nowIso,
          answerUpdatedAtMs: clickServerMs,
          flagUpdatedAtMs: base.flagUpdatedAtMs ?? null,
        };

        setResponses((prev) => ({
          ...prev,
          [itemPosition]: updated,
        }));
        responsesRef.current = {
          ...responsesRef.current,
          [itemPosition]: updated,
        };

        const flagStillConfirmed = !pendingFlagPositionsRef.current.includes(itemPosition);
        writeAttemptOfflineEntry(learnerId, attemptId, {
          itemPosition,
          selectedOptionId: nextSelectedOptionId,
          selectedOptionIds: nextSelection,
          flagged: base.flagged,
          sequenceRev: nextRev,
          updatedAt: nowIso,
          confirmed: false,
          answerUpdatedAtMs: clickServerMs,
          flagUpdatedAtMs: base.flagUpdatedAtMs ?? null,
          answerConfirmed: false,
          flagConfirmed: flagStillConfirmed,
          serverConfirmedOptionId: serverConfirmed?.[0] ?? null,
          serverConfirmedOptionIds: serverConfirmed,
        });

        clearRetryForKey(`answer:${itemPosition}`);
        if (matchesServerWhileOffline) {
          setIsOnline(false);
          removePendingPosition('answer', itemPosition);
          setFailedAnswerPositions((prev) => removeValue(prev, itemPosition));
          return;
        }

        setPendingAnswerPositions((prev) => {
          const next = addSortedUnique(prev, itemPosition);
          pendingAnswerPositionsRef.current = next;
          return next;
        });

        if (offlineNow) {
          setIsOnline(false);
          setFailedAnswerPositions((prev) => addSortedUnique(prev, itemPosition));
          scheduleRetryForKey(itemPosition, 'answer');
          return;
        }

        void persistSingleMutation(itemPosition, 'answer', {
          selectedOptionId: nextSelectedOptionId,
          selectedOptionIds: nextSelection,
          isMultiResponse: true,
          sequenceRev: nextRev,
          answerUpdatedAtMs: clickServerMs,
        });
        return;
      }

      // Flag toggle: completely independent from answer state & submission!
      const nextFlagged = !base.flagged;
      const baseSelection = normalizeSelectedOptionIds(
        base.selectedOptionIds,
        base.selectedOptionId,
        orderedOptionIds
      );
      const updated: AttemptResponseStateDTO = {
        selectedOptionId: baseSelection?.[0] ?? null,
        selectedOptionIds: baseSelection,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: nowIso,
        answerUpdatedAtMs: base.answerUpdatedAtMs ?? null,
        flagUpdatedAtMs: clickServerMs,
      };

      setResponses((prev) => ({
        ...prev,
        [itemPosition]: updated,
      }));
      responsesRef.current = {
        ...responsesRef.current,
        [itemPosition]: updated,
      };

      // Another tab may hold this answer as unsaved without it being pending here.
      const answerStillConfirmed =
        !pendingAnswerPositionsRef.current.includes(itemPosition) &&
        (buffered === undefined || isEntryAnswerConfirmed(buffered));
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: baseSelection?.[0] ?? null,
        selectedOptionIds: baseSelection,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: nowIso,
        confirmed: false,
        answerUpdatedAtMs: base.answerUpdatedAtMs ?? null,
        flagUpdatedAtMs: clickServerMs,
        answerConfirmed: answerStillConfirmed,
        flagConfirmed: false,
        serverConfirmedOptionId: serverConfirmed?.[0] ?? null,
        serverConfirmedOptionIds: serverConfirmed,
      });

      clearRetryForKey(`flag:${itemPosition}`);
      setPendingFlagPositions((prev) => {
        const next = addSortedUnique(prev, itemPosition);
        pendingFlagPositionsRef.current = next;
        return next;
      });

      if (offlineNow) {
        setIsOnline(false);
        setFailedFlagPositions((prev) => addSortedUnique(prev, itemPosition));
        scheduleRetryForKey(itemPosition, 'flag');
        return;
      }

      void persistSingleMutation(itemPosition, 'flag', {
        flagged: nextFlagged,
        sequenceRev: nextRev,
        flagUpdatedAtMs: clickServerMs,
      });
    },
    [
      allocateClickServerMs,
      attemptId,
      clearRetryForKey,
      learnerId,
      persistSingleMutation,
      removePendingPosition,
      scheduleRetryForKey,
    ]
  );

  const executeServerSubmit = useCallback(async () => {
    if (submitBusy || expiredLockRef.current || endedElsewhereRef.current) return;
    setSubmitBusy(true);
    setSubmitError(null);
    stopSubmitNoReplyPolling();
    let didNavigate = false;
    try {
      const res = await fetchWithTimeout(
        `/api/attempts/${encodeURIComponent(attemptId)}/submit`,
        {
          method: 'POST',
          credentials: 'same-origin',
        },
        TEST_REQUEST_TIMEOUT_MS
      );
      if (!isMountedRef.current || redirectedRef.current) return;

      if (res.status === 401) {
        setSessionExpired(true);
        setSubmitError('Your session expired. Sign in to submit your answers.');
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        resultsUrl?: string;
        error?: unknown;
        message?: unknown;
      } | null;

      if (res.status === 409) {
        void syncAttemptWithServer(false, { blocking: false, redirectOnEnded: false });
        return;
      }

      if (!res.ok || !body?.ok) {
        setSubmitError(
          extractClientErrorMessage(body, `Submission failed (${res.status})`, res.status)
        );
        setSubmitFeedbackScrollNonce((n) => n + 1);
        return;
      }

      didNavigate = true;
      navigateToResults(body.resultsUrl);
    } catch {
      if (!isMountedRef.current || redirectedRef.current) return;
      setSubmitError(SUBMIT_NO_REPLY_MESSAGE);
      setSubmitFeedbackScrollNonce((n) => n + 1);
      setSubmitNoReplyPolling(true);
    } finally {
      if (!didNavigate && isMountedRef.current) {
        setSubmitBusy(false);
      }
    }
  }, [attemptId, navigateToResults, stopSubmitNoReplyPolling, submitBusy, syncAttemptWithServer]);

  const handleRequestSubmit = async () => {
    if (submitBusy || savingForSubmit || expiredLockRef.current || endedElsewhereRef.current) return;

    for (const pos of getAnswersNewerThanServer(
      responsesRef.current,
      serverAnswerTimesRef.current
    )) {
      addPendingPosition('answer', pos);
    }
    const currentPendingAnswers = [...pendingAnswerPositionsRef.current];
    if (currentPendingAnswers.length === 0) {
      await executeServerSubmit();
      return;
    }

    const submitToken = submitAttemptTokenRef.current + 1;
    submitAttemptTokenRef.current = submitToken;
    setSavingForSubmit(true);
    setSubmitError(null);
    stopSubmitNoReplyPolling();

    const deadlineMs = Date.now() + SUBMIT_FLUSH_WAIT_MS;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    try {
      const promises = currentPendingAnswers.map((pos) => {
        const key = `answer:${pos}`;
        const existingInFlight = inFlightPromisesRef.current.get(key);
        if (existingInFlight) {
          return existingInFlight;
        }
        clearRetryForKey(key);
        return retrySinglePending(pos, 'answer', { force: true });
      });

      const remainingMs = Math.max(0, deadlineMs - Date.now());
      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        timerId = setTimeout(() => resolve('timeout'), remainingMs);
      });

      const raceResult = await Promise.race([
        Promise.all(promises).then(() => 'done' as const),
        timeoutPromise,
      ]);

      if (
        !isMountedRef.current ||
        redirectedRef.current ||
        submitAttemptTokenRef.current !== submitToken ||
        modeRef.current !== 'review' ||
        expiredLockRef.current ||
        endedElsewhereRef.current
      ) {
        return;
      }

      if (raceResult === 'done' && pendingAnswerPositionsRef.current.length === 0) {
        setShowBlockedSubmitBox(false);
        setSavingForSubmit(false);
        await executeServerSubmit();
        return;
      }

      setShowBlockedSubmitBox(true);
      setSubmitFeedbackScrollNonce((n) => n + 1);
    } finally {
      if (timerId !== null) clearTimeout(timerId);
      if (isMountedRef.current && submitAttemptTokenRef.current === submitToken) {
        setSavingForSubmit(false);
      }
    }
  };

  const handleSubmitWithoutUnsaved = async () => {
    if (submitBusy || expiredLockRef.current || endedElsewhereRef.current) return;
    submitAttemptTokenRef.current += 1;
    setSavingForSubmit(false);
    await executeServerSubmit();
  };

  const handleConfirmAbandon = async () => {
    if (abandonBusy || expiredLockRef.current || endedElsewhereRef.current) return;
    setAbandonBusy(true);
    setAbandonError(null);
    let didNavigate = false;
    try {
      const res = await fetchWithTimeout(
        `/api/attempts/${encodeURIComponent(attemptId)}/abandon`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        },
        TEST_REQUEST_TIMEOUT_MS
      );
      if (!isMountedRef.current || redirectedRef.current) return;

      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        returnUrl?: string;
        error?: unknown;
        message?: unknown;
      } | null;

      if (res.status === 409 && body?.error === 'attempt_expired') {
        setAbandonDialogOpen(false);
        captureExpiredUnsavedSnapshot();
        setExpiredLock(true);
        return;
      }

      if (res.status === 409 && body?.error === 'attempt_already_finalized') {
        setAbandonDialogOpen(false);
        void syncAttemptWithServer(false, { blocking: false, redirectOnEnded: false });
        return;
      }

      if (!res.ok || !body?.ok) {
        setAbandonError(
          extractClientErrorMessage(body, 'Could not abandon attempt', res.status)
        );
        return;
      }

      didNavigate = true;
      replaceOutOfAttempt(body.returnUrl || fallbackReturnUrl);
    } catch {
      if (isMountedRef.current) {
        setAbandonError(ABANDON_NO_REPLY_MESSAGE);
      }
    } finally {
      if (!didNavigate && isMountedRef.current) {
        setAbandonBusy(false);
      }
    }
  };

  const answeredCount = useMemo(
    () =>
      items.filter((item) => {
        const resp = responses[item.itemPosition];
        return isQuestionAnswered(item.pickCount, resp?.selectedOptionIds, resp?.selectedOptionId);
      }).length,
    [items, responses]
  );
  const unansweredCount = totalQuestions - answeredCount;
  const flaggedCount = useMemo(
    () => items.filter((item) => Boolean(responses[item.itemPosition]?.flagged)).length,
    [items, responses]
  );

  const filteredFlatItems = useMemo(() => {
    if (!isFlatMock) return [];
    return items.filter((item) => {
      if (navFilter === 'unanswered') {
        const resp = responses[item.itemPosition];
        return !isQuestionAnswered(item.pickCount, resp?.selectedOptionIds, resp?.selectedOptionId);
      }
      if (navFilter === 'flagged') {
        return Boolean(responses[item.itemPosition]?.flagged);
      }
      return true;
    });
  }, [isFlatMock, items, navFilter, responses]);

  const filteredGroups = useMemo(() => {
    if (isFlatMock) return [];
    return scenarioGroups.map((group) => {
      const visible = group.items.filter((item) => {
        if (navFilter === 'unanswered') {
          const resp = responses[item.itemPosition];
          return !isQuestionAnswered(
            item.pickCount,
            resp?.selectedOptionIds,
            resp?.selectedOptionId
          );
        }
        if (navFilter === 'flagged') {
          return Boolean(responses[item.itemPosition]?.flagged);
        }
        return true;
      });
      const answeredInGroup = group.items.filter((item) => {
        const resp = responses[item.itemPosition];
        return isQuestionAnswered(item.pickCount, resp?.selectedOptionIds, resp?.selectedOptionId);
      }).length;
      return {
        ...group,
        visibleItems: visible,
        answeredInGroup,
      };
    });
  }, [isFlatMock, navFilter, responses, scenarioGroups]);

  const totalMatchingNavItems = isFlatMock
    ? filteredFlatItems.length
    : filteredGroups.reduce((sum, g) => sum + g.visibleItems.length, 0);

  const currentResponse = responses[currentItem?.itemPosition ?? 0] ?? {
    selectedOptionId: null,
    selectedOptionIds: null,
    flagged: false,
    sequenceRev: 0,
    updatedAt: null,
  };

  const hasPendingAnswers = pendingAnswerPositions.length > 0;
  const hasFailedAny = failedAnswerPositions.length > 0 || failedFlagPositions.length > 0;
  const hasAnyPending = hasPendingAnswers || pendingFlagPositions.length > 0;

  const visualSaveStatus: VisualSaveStatus =
    !isOnline && hasPendingAnswers
      ? 'offline'
      : hasFailedAny
        ? 'failed'
        : inFlightCount > 0 || hasAnyPending
          ? 'saving'
          : 'saved';

  const isEndedElsewhere = endedElsewhere !== null;
  const isTestEnded = expiredLock || isEndedElsewhere;

  // Announce "Not saved yet" and "Saved" strictly once per state change
  useEffect(() => {
    if (abandonDialogOpen || isTestEnded || sessionExpired) return;
    const transition = resolveSaveAnnouncementTransition(
      prevAnnouncedBucketRef.current,
      visualSaveStatus
    );
    prevAnnouncedBucketRef.current = transition.nextBucket;
    if (transition.announcement !== null) {
      setSaveAnnouncement(transition.announcement);
    }
  }, [abandonDialogOpen, isTestEnded, sessionExpired, visualSaveStatus]);

  const buildBlockedSubmitCopy = () => {
    const blankNumbers: number[] = [];
    const earlierNumbers: number[] = [];
    const unsureNumbers: number[] = [];
    const onlyAnswerSentNumbers: number[] = [];
    for (const pos of pendingAnswerPositions) {
      const resp = responses[pos];
      const localSelection = normalizeSelectedOptionIds(
        resp?.selectedOptionIds,
        resp?.selectedOptionId
      );
      const serverConfirmed = serverConfirmedOptionIdsRef.current[pos] ?? null;
      const diffKind = classifyUnsavedAnswerForPosition({
        localSelection,
        serverConfirmedSelection: serverConfirmed,
        hasUncertainSave: hasUncertainAnswerSave(uncertainAnswerSavesRef.current, pos),
      });
      if (diffKind === 'blank') {
        blankNumbers.push(pos + 1);
      } else if (diffKind === 'earlier') {
        earlierNumbers.push(pos + 1);
      } else if (diffKind === 'unsure') {
        unsureNumbers.push(pos + 1);
        if (isOnlyAnswerSent(pos, serverConfirmed, resp?.answerUpdatedAtMs)) {
          onlyAnswerSentNumbers.push(pos + 1);
        }
      }
    }
    const named = keepPicturedMockText(
      { blankNumbers, earlierNumbers, unsureNumbers },
      onlyAnswerSentNumbers
    );
    return formatBlockedSubmitBody(
      named.blankNumbers,
      named.earlierNumbers,
      named.unsureNumbers
    );
  };
  // Not memoized: refs hold whether a save got its reply.
  const blockedSubmitCopy = showBlockedSubmitBox ? buildBlockedSubmitCopy() : '';

  const showSaveIssueSubBar =
    !isTestEnded &&
    !sessionExpired &&
    (visualSaveStatus === 'offline' || visualSaveStatus === 'failed');
  const showHeaderStatus =
    !showSaveIssueSubBar &&
    !(sessionExpired && !isTestEnded) &&
    !(expiredLock && expiredUnsavedBannerText !== null);

  const isInteractionDisabled = isTestEnded || isVerifying;
  const submitButtonLabel =
    unansweredCount > 0
      ? `Submit with ${unansweredCount} unanswered`
      : 'Submit mock exam';
  const isNextDisabled = currentPosition >= totalQuestions - 1 || isTestEnded;

  const renderNavItemButton = (item: AttemptItemDTO) => {
    const resp = responses[item.itemPosition];
    const itemPickCount = normalizePickCount(item.pickCount);
    const selectedCount = countSelectedOptions(resp?.selectedOptionIds, resp?.selectedOptionId);
    const isAnswered = isQuestionAnswered(
      itemPickCount,
      resp?.selectedOptionIds,
      resp?.selectedOptionId
    );
    const isFlagged = Boolean(resp?.flagged);
    const isCurrent = item.itemPosition === currentPosition;
    const isPartialMulti =
      itemPickCount !== null && selectedCount > 0 && selectedCount < itemPickCount;
    const itemAriaLabel = `Question ${item.itemPosition + 1}, ${
      isAnswered
        ? 'answered'
        : isPartialMulti
          ? `unanswered (${selectedCount} of ${itemPickCount} selected)`
          : 'unanswered'
    }${isFlagged ? ', flagged' : ''}`;
    return (
      <button
        key={item.itemPosition}
        type="button"
        disabled={isTestEnded}
        data-testid={`nav-item-${item.itemPosition}`}
        data-answered={isAnswered ? 'true' : 'false'}
        data-flagged={isFlagged ? 'true' : 'false'}
        aria-label={itemAriaLabel}
        aria-current={isCurrent ? 'step' : undefined}
        onClick={() => jumpToQuestion(item.itemPosition)}
        className={`inline-flex min-h-11 min-w-14 items-center justify-center gap-1 rounded-lg px-2 text-note tabular-nums transition-colors ${
          isCurrent
            ? `bg-accent-fill font-semibold text-accent-ink${isFlagged ? ' ring-2 ring-inset ring-warn' : ''}`
            : isAnswered
              ? `bg-selection font-medium text-accent hover:bg-raised-hover${isFlagged ? ' ring-1 ring-inset ring-warn' : ''}`
              : `bg-raised font-medium text-ink-muted hover:bg-raised-hover hover:text-ink${isFlagged ? ' ring-1 ring-inset ring-warn' : ''}`
        }`}
      >
        <span>{item.itemPosition + 1}</span>
        {isFlagged && (
          <Flag
            aria-hidden="true"
            className={`size-3 ${isCurrent ? 'text-accent-ink' : 'text-warn'}`}
          />
        )}
      </button>
    );
  };

  const renderReviewJumpButton = (item: AttemptItemDTO) => {
    const resp = responses[item.itemPosition];
    const itemPickCount = normalizePickCount(item.pickCount);
    const selectedCount = countSelectedOptions(resp?.selectedOptionIds, resp?.selectedOptionId);
    const isAnswered = isQuestionAnswered(
      itemPickCount,
      resp?.selectedOptionIds,
      resp?.selectedOptionId
    );
    const isPartialMulti =
      itemPickCount !== null && selectedCount > 0 && selectedCount < itemPickCount;
    const { selectedLetters } = isAnswered
      ? resolveItemLetters({
          options: item.options,
          selectedOptionId: resp?.selectedOptionId,
          selectedOptionIds: resp?.selectedOptionIds,
        })
      : { selectedLetters: [] };
    const selectedLetterBadge =
      selectedLetters.length > 0 ? formatDisplayLettersCompact(selectedLetters) : null;
    const selectedLetterAria =
      selectedLetters.length > 0 ? formatDisplayLettersProse(selectedLetters) : null;
    const isCurrent = item.itemPosition === currentPosition;
    const isFlagged = Boolean(resp?.flagged);
    const isPendingLocal = pendingAnswerPositions.includes(item.itemPosition);
    const itemAriaLabel = `Question ${item.itemPosition + 1}, ${
      isAnswered
        ? selectedLetterAria
          ? `answered, selected ${selectedLetterAria}`
          : 'answered'
        : isPartialMulti
          ? `unanswered (${selectedCount} of ${itemPickCount} selected)`
          : 'unanswered'
    }${isFlagged ? ', flagged' : ''}${isPendingLocal ? ', not saved yet' : ''}`;
    return (
      <button
        key={item.itemPosition}
        type="button"
        disabled={isTestEnded}
        data-testid={`review-jump-${item.itemPosition}`}
        aria-label={itemAriaLabel}
        onClick={() => jumpToQuestion(item.itemPosition)}
        className={`inline-flex min-h-11 min-w-[4rem] items-center justify-center gap-1 rounded-lg px-2 text-note font-medium tabular-nums transition-colors ${
          isPendingLocal
            ? 'bg-bad-soft text-bad ring-1 ring-inset ring-bad hover:bg-raised-hover'
            : isAnswered
              ? `bg-selection text-accent hover:bg-raised-hover${isFlagged ? ' ring-1 ring-inset ring-warn' : ''}`
              : `bg-raised text-ink-muted hover:bg-raised-hover hover:text-ink${isFlagged || isPartialMulti ? ' ring-1 ring-inset ring-warn' : ''}`
        }`}
      >
        <span>{item.itemPosition + 1}</span>
        {isAnswered && selectedLetterBadge ? (
          <span className="opacity-80">{selectedLetterBadge}</span>
        ) : null}
        {isFlagged && <Flag aria-hidden="true" className="size-3 text-warn" />}
        {isPendingLocal && <CircleAlert aria-hidden="true" className="size-3.5 shrink-0 text-bad" />}
      </button>
    );
  };

  return (
    <div
      data-testid="mock-exam-runner"
      onClickCapture={handleRunnerClickCapture}
      style={{ '--runner-sticky-h': `${stickyHeaderHeight}px` } as React.CSSProperties}
      className={`min-h-dvh bg-canvas text-ink ${isFlatMock ? styles.topic : styles.mock}`}
    >
      <div
        role="status"
        aria-live={abandonDialogOpen ? 'off' : 'polite'}
        aria-atomic="true"
        data-testid="question-nav-announcement"
        className="sr-only"
      >
        {questionAnnouncement}
      </div>
      <div
        role="status"
        aria-live={abandonDialogOpen ? 'off' : 'polite'}
        aria-atomic="true"
        data-testid="save-status-announcement"
        className="sr-only"
      >
        {saveAnnouncement}
      </div>
      <div>
        {/* Single sticky header container prevents header/sub-bar growth from overlapping mobile tabs */}
        <div ref={stickyHeaderRef} className="sticky top-0 z-30">
          {/* Distraction-free Mock Runner Bar — strictly ZERO TopNav or Course links */}
          <header
            className={
              isFlatMock
                ? 'glass-chrome min-h-14 border-x-0 border-t-0'
                : 'glass-chrome min-h-14 border-x-0 border-t-0 py-1.5'
            }
          >
            <div
              className={
                isFlatMock
                  ? 'mx-auto flex min-h-14 w-full max-w-3xl flex-wrap items-center justify-between gap-x-2 gap-y-1 px-5 py-1.5 sm:px-8'
                  : 'mx-auto flex min-h-11 w-full max-w-7xl flex-wrap items-center justify-between gap-x-2 gap-y-1 px-4 sm:px-6'
              }
            >
              <div className="min-w-[min(7rem,100%)] flex-1">
                <p className="break-words text-ui font-medium text-ink">{title}</p>
                {isFlatMock ? (
                  <p className="text-note text-ink-muted">Without the Tutor</p>
                ) : (
                  <p className="text-note text-ink-muted tabular-nums">
                    <span className="lg:hidden">
                      Scenario {currentScenarioGroup?.scenarioNumber ?? 1} of {scenarioGroups.length}{' '}
                      ·{' '}
                    </span>
                    Without the Tutor
                  </p>
                )}
              </div>

              <div className="flex max-w-full flex-wrap items-center gap-2 sm:gap-3">
                <MockExamTimer
                  expiresAtMs={timerClock.expiresAtMs}
                  serverOffsetMs={timerClock.serverOffsetMs}
                  expiredLock={expiredLock}
                  isVerifying={isVerifying}
                  endedElsewhere={isEndedElsewhere}
                  announcementsPaused={abandonDialogOpen}
                  onExpired={handleTimerExpired}
                />

                {showHeaderStatus && (
                  <span
                    data-testid="save-status"
                    className={`text-note ${
                      !isTestEnded && visualSaveStatus === 'saving'
                        ? 'text-ink-muted'
                        : 'text-ink-faint'
                    }`}
                  >
                    {!isTestEnded && visualSaveStatus === 'saving' ? 'Saving…' : 'Saved'}
                  </span>
                )}

                <AttemptOptions
                  triggerRef={menuTriggerRef}
                  menuRef={menuPanelRef}
                  ended={isTestEnded}
                  reviewLoading={reviewLoading}
                  onReview={() => void requestOpenReviewScreen()}
                  onAbandon={() => {
                    reviewClickSpotRef.current = null;
                    setAbandonDialogOpen(true);
                  }}
                />
              </div>
            </div>
          </header>

          {/* Offline or failed saves use the status row unless the session expired. */}
          {showSaveIssueSubBar && (
            <div
              data-testid={
                visualSaveStatus === 'offline' ? 'mock-offline-bar' : 'mock-save-status-bar'
              }
              className={styles.notice}
            >
              <button
                type="button"
                disabled={isTestEnded}
                onClick={() => void retryAllPendingNow({ force: true })}
                data-testid="save-status"
                className="inline-flex min-h-11 items-center text-note font-medium text-warn underline underline-offset-4"
              >
                {visualSaveStatus === 'offline'
                  ? formatOfflineWaitingStatus(pendingAnswerPositions.length)
                  : 'Not saved yet. Trying again.'}
              </button>
            </div>
          )}

          {/* Sole Session Expired Banner on 401 */}
          {sessionExpired && !isTestEnded && (
            <div
              role="alert"
              data-testid="session-expired-banner"
              className={`${styles.notice} text-ui text-warn`}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <p className="text-warn">
                  <span data-testid="save-status" className="font-semibold">
                    Sign in required
                  </span>{' '}
                  — Your session expired. Your answers are saved in this browser.
                </p>
                <Link href={signInAttemptHref} className="btn-quiet min-h-11 text-accent">
                  Sign in to save your answers
                </Link>
              </div>
            </div>
          )}

          {/* Ended in Another Tab or Computer Banner (never says "Time expired") */}
          {endedElsewhere && !expiredLock && (
            <div
              role="alert"
              data-testid="ended-elsewhere-banner"
              className={`${styles.notice} text-ui text-bad`}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <p>
                  {endedElsewhere.reason === 'submitted'
                    ? 'You submitted this test in another tab or on another computer.'
                    : 'You left this test in another tab or on another computer.'}
                </p>
                <Link
                  href={endedElsewhere.href}
                  replace
                  data-testid="ended-elsewhere-link"
                  className="btn-quiet min-h-11 text-accent"
                >
                  {endedElsewhere.reason === 'submitted'
                    ? 'See results'
                    : 'Back to the start page'}
                </Link>
              </div>
            </div>
          )}

          {/* Auto-Expiry Lock Banner at 00:00 with recovery controls */}
          {expiredLock && (
            <div
              role="alert"
              data-testid="mock-expiry-lock-banner"
              className={`${styles.notice} text-ui text-bad`}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <p>
                  {expiredUnsavedBannerText && !sessionExpired
                    ? expiredUnsavedBannerText
                    : expirySyncError
                      ? expirySyncError
                      : expirySyncing
                        ? 'Time expired (0:00:00). Locking inputs and finalizing your saved answers…'
                        : 'Time expired (0:00:00). Opening your results…'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={expirySyncing}
                    data-testid="expiry-retry-button"
                    onClick={() => void syncAttemptWithServer(true)}
                    className="btn-secondary"
                  >
                    {expirySyncing ? 'Checking results…' : 'Retry opening results'}
                  </button>
                  {sessionExpired ? (
                    <Link
                      href={signInResultsHref}
                      data-testid="expiry-sign-in-link"
                      className="btn-quiet min-h-11 text-accent"
                    >
                      Sign in to open your results
                    </Link>
                  ) : (
                    <Link
                      href={resultsPath}
                      data-testid="expiry-open-results-link"
                      className="btn-quiet min-h-11 text-accent"
                    >
                      Open results
                    </Link>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Mobile Sticky Scenario | Question Tabs (< lg / 390px) — omitted on flat Mock Exams */}
          {mode === 'question' && !isFlatMock && (
            <div
              data-testid="mock-mobile-tabs"
              role="tablist"
              aria-label="Mock exam view switcher"
              className="flex border-b border-line bg-canvas px-4 lg:hidden"
            >
              <button
                ref={scenarioTabRef}
                id="mock-mobile-tab-scenario"
                type="button"
                role="tab"
                aria-selected={mobileTab === 'scenario'}
                aria-controls="mock-scenario-pane"
                tabIndex={mobileTab === 'scenario' ? 0 : -1}
                data-testid="mock-mobile-tab-scenario"
                onClick={() => handleSelectMobileTab('scenario')}
                onKeyDown={handleMobileTabKeyDown}
                className="tab flex-1 text-center"
              >
                Scenario {currentScenarioGroup?.scenarioNumber ?? 1}
              </button>
              <button
                ref={questionTabRef}
                id="mock-mobile-tab-question"
                type="button"
                role="tab"
                aria-selected={mobileTab === 'question'}
                aria-controls="mock-question-pane"
                tabIndex={mobileTab === 'question' ? 0 : -1}
                data-testid="mock-mobile-tab-question"
                onClick={() => handleSelectMobileTab('question')}
                onKeyDown={handleMobileTabKeyDown}
                className="tab flex-1 text-center tabular-nums"
              >
                Question {(currentItem?.itemPosition ?? 0) + 1}/{totalQuestions}
              </button>
            </div>
          )}
        </div>

        {/* Active Question Mode: Flat single column matching TopicTestRunner, or Desktop 5:7 Split & Mobile Tab Panes */}
        {mode === 'question' && currentItem && (
          <main
            id="main-content"
            tabIndex={-1}
            className={
              isFlatMock
                ? `mx-auto w-full max-w-3xl px-5 py-6 sm:px-8 sm:py-10 focus:outline-none ${styles.reading}`
                : `mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:py-6 focus:outline-none ${styles.reading}`
            }
          >
            {/* Scenario Brief Pane — omitted completely on flat Mock Exams */}
            {!isFlatMock && (
            <section
              ref={scenarioPaneRef}
              id="mock-scenario-pane"
              role={isDesktopSplit ? undefined : 'tabpanel'}
              aria-labelledby={
                isDesktopSplit ? 'scenario-brief-heading' : 'mock-mobile-tab-scenario'
              }
              tabIndex={0}
              data-testid="mock-scenario-pane"
              data-scenario-id={currentScenarioId}
              onScroll={(e) => {
                if (suppressScenarioScrollSaveRef.current) return;
                if (!isDesktopSplit && mobileTab !== 'scenario') return;
                scenarioScrollByIdRef.current[currentScenarioId] = e.currentTarget.scrollTop;
              }}
              className={`rounded-2xl border border-line bg-surface max-h-[calc(100dvh-var(--runner-sticky-h,7rem)-2rem)] overflow-y-auto overscroll-contain p-5 sm:p-6 lg:sticky lg:top-[calc(var(--runner-sticky-h,3.5rem)+1.25rem)] lg:col-span-5 lg:block lg:max-h-[calc(100dvh-var(--runner-sticky-h,3.5rem)-2.5rem)] lg:overflow-y-auto lg:overscroll-contain ${
                mobileTab === 'scenario' ? 'block' : 'hidden'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <span
                  data-testid="mock-scenario-header-label"
                  className="text-note font-medium text-ink-muted"
                >
                  Scenario {currentScenarioGroup?.scenarioNumber ?? 1} of {scenarioGroups.length}
                  {currentScenarioShortName ? ` · ${currentScenarioShortName}` : ''}
                </span>
              </div>

              <h2
                id="scenario-brief-heading"
                className="mt-4 text-lead font-medium text-ink"
              >
                {currentScenarioGroup
                  ? stripScenarioPrefix(currentScenarioGroup.title)
                  : 'Enterprise Scenario'}
              </h2>

              {currentScenarioGroup?.bodyMarkdown && (
                <div className="mt-4 text-body text-ink-body">
                  <PlainMarkdown
                    text={currentScenarioGroup.bodyMarkdown}
                    allowLinks={false}
                    headingBaseLevel={3}
                  />
                </div>
              )}

              {currentScenarioGroup && currentScenarioGroup.artifacts.length > 0 && (
                <div className="mt-6 divide-y divide-line border-t border-line">
                  <p className="py-3 text-note font-medium text-ink-muted">Scenario artifacts</p>
                  {currentScenarioGroup.artifacts.map((art, idx) => {
                    const rendered = renderScenarioArtifact(art, idx);
                    if (!rendered) return null;
                    return (
                      <div key={idx} className="space-y-2 py-3">
                        <p className="text-note font-medium text-ink-muted">
                          {rendered.title}
                        </p>
                        {rendered.kind === 'markdown' ? (
                          <div className="text-ui text-ink-body">
                            <PlainMarkdown
                              text={rendered.content}
                              allowLinks={false}
                              headingBaseLevel={3}
                            />
                          </div>
                        ) : (
                          <pre tabIndex={0} className="code-block">
                            <code>{rendered.content}</code>
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
            )}

            {/* Question + A-D + Navigator Pane */}
            <div
              ref={(node) => {
                questionPaneRef.current = node;
              }}
              id="mock-question-pane"
              role={isFlatMock || isDesktopSplit ? undefined : 'tabpanel'}
              aria-labelledby={
                isFlatMock || isDesktopSplit ? undefined : 'mock-mobile-tab-question'
              }
              data-testid="mock-question-pane"
              onScroll={(e) => {
                questionScrollRef.current = e.currentTarget.scrollTop;
              }}
              className={
                isFlatMock
                  ? undefined
                  : `lg:col-span-7 lg:block ${mobileTab === 'question' ? 'block' : 'hidden'}`
              }
            >
              {/* Active Question Panel */}
              <section
                aria-labelledby="question-heading"
                data-testid="active-question-panel"
                className="rounded-2xl border border-line bg-surface p-6 sm:p-8"
              >
                <div
                  className={
                    isFlatMock
                      ? 'flex flex-wrap items-center justify-between gap-3'
                      : 'flex flex-wrap items-start justify-between gap-3'
                  }
                >
                  <div>
                    <h1
                      ref={questionHeadingRef}
                      id="question-heading"
                      tabIndex={-1}
                      data-testid="question-counter"
                      className="rounded-sm text-ui font-medium text-ink-muted tabular-nums focus:outline-none"
                    >
                      Question {currentItem.itemPosition + 1} of {totalQuestions}
                    </h1>
                    {!isFlatMock && (
                      <p className="mt-0.5 text-note text-ink-faint tabular-nums">
                        Scenario {currentScenarioGroup?.scenarioNumber ?? 1} · Item{' '}
                        {withinScenarioIndex + 1} of {currentScenarioGroup?.items.length ?? 15}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={isInteractionDisabled}
                    aria-pressed={currentResponse.flagged}
                    data-testid="flag-toggle-button"
                    onClick={() =>
                      applyLocalResponseMutation(currentItem.itemPosition, { kind: 'toggle_flag' })
                    }
                    className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-3.5 py-1.5 text-ui font-medium transition-colors disabled:opacity-50 sm:pointer-fine:min-h-10 ${
                      currentResponse.flagged
                        ? 'border-warn bg-warn-soft text-warn'
                        : 'border-line bg-raised text-ink-muted hover:bg-raised-hover hover:text-ink'
                    }`}
                  >
                    <Flag aria-hidden="true" className="size-4" />
                    <span>{currentResponse.flagged ? 'Flagged' : 'Flag for review'}</span>
                  </button>
                </div>

                <div data-testid="question-stem" className="mt-4 text-lead font-medium text-ink">
                  <PlainMarkdown
                    text={currentItem.stemMarkdown}
                    allowLinks={false}
                    headingBaseLevel={2}
                  />
                </div>

                {isVerifying && !isTestEnded && (
                  <p
                    role={abandonDialogOpen ? undefined : 'status'}
                    data-testid="verifying-status"
                    className="mt-4 text-note text-ink-muted"
                  >
                    Checking your latest saved answers…
                  </p>
                )}

                <AttemptQuestionChoices
                  itemPosition={currentItem.itemPosition}
                  pickCount={currentItem.pickCount}
                  options={currentItem.options}
                  selectedOptionId={currentResponse.selectedOptionId}
                  selectedOptionIds={currentResponse.selectedOptionIds}
                  disabled={isInteractionDisabled}
                  onSelectSingle={(optionId) =>
                    applyLocalResponseMutation(currentItem.itemPosition, {
                      kind: 'select_option',
                      optionId,
                    })
                  }
                  onToggleMulti={(optionId) =>
                    applyLocalResponseMutation(currentItem.itemPosition, {
                      kind: 'toggle_multi_option',
                      optionId,
                    })
                  }
                />

                {/* Footer Controls */}
                <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={currentPosition === 0 || isTestEnded}
                      data-testid="prev-question-button"
                      onClick={() => handleStepQuestionClick(-1)}
                      className="btn-secondary"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={isNextDisabled}
                      data-testid="next-question-button"
                      onClick={() => handleStepQuestionClick(1)}
                      className={isNextDisabled ? 'btn-secondary' : 'btn-primary'}
                    >
                      Next
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={isTestEnded || reviewLoading}
                    aria-busy={reviewLoading || undefined}
                    data-testid="review-submit-button"
                    onClick={(e) => void requestOpenReviewScreen(e)}
                    className={`${isNextDisabled ? 'btn-primary' : 'btn-secondary'} min-w-0 max-w-full text-center wrap-anywhere`}
                  >
                    Review &amp; submit
                  </button>
                </div>
              </section>

              {/* Question Navigator (Flat wrap on flat Mock Exams; Scenario-grouped otherwise) */}
              <section
                aria-label="Question navigator"
                data-testid="question-navigator"
                className="mt-5 rounded-2xl border border-line bg-surface p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line">
                  <div
                    className="-mb-px flex flex-wrap items-center gap-4"
                    role="group"
                    aria-label="Filter questions"
                  >
                    <button
                      type="button"
                      aria-pressed={navFilter === 'all'}
                      data-testid="nav-filter-all"
                      onClick={() => setNavFilter('all')}
                      className="tab"
                    >
                      All ({totalQuestions})
                    </button>
                    <button
                      type="button"
                      aria-pressed={navFilter === 'unanswered'}
                      data-testid="nav-filter-unanswered"
                      onClick={() => setNavFilter('unanswered')}
                      className="tab"
                    >
                      Unanswered ({unansweredCount})
                    </button>
                    <button
                      type="button"
                      aria-pressed={navFilter === 'flagged'}
                      data-testid="nav-filter-flagged"
                      onClick={() => setNavFilter('flagged')}
                      className="tab"
                    >
                      Flagged ({flaggedCount})
                    </button>
                  </div>

                  <span className="py-2 text-note text-ink-faint tabular-nums">
                    {answeredCount}/{totalQuestions} answered
                  </span>
                </div>

                {totalMatchingNavItems === 0 ? (
                  <p data-testid="nav-filter-empty" className="mt-3 text-note text-ink-faint">
                    No questions match this filter.
                  </p>
                ) : isFlatMock ? (
                  <div
                    data-testid="nav-flat-grid"
                    className="mt-3 flex flex-wrap gap-1.5"
                  >
                    {filteredFlatItems.map((item) => renderNavItemButton(item))}
                  </div>
                ) : (
                  <div className="mt-4 space-y-4">
                    {filteredGroups.map((group) => {
                      if (group.visibleItems.length === 0) return null;
                      return (
                        <div
                          key={group.scenarioId}
                          data-testid={`nav-scenario-group-${group.scenarioId}`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <p className="text-note font-medium text-ink-muted tabular-nums">
                              {formatScenarioHeading(group.scenarioNumber, group.title)}
                            </p>
                            <span className="shrink-0 text-note text-ink-faint tabular-nums">
                              {group.answeredInGroup}/{group.items.length}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {group.visibleItems.map((item) => renderNavItemButton(item))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div
                  aria-hidden="true"
                  data-testid="question-navigator-legend"
                  className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-3 text-note text-ink-faint"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block size-3 rounded-xs bg-accent-fill" />
                    Current
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block size-3 rounded-xs bg-selection" />
                    Answered
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block size-3 rounded-xs bg-raised" />
                    Unanswered
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Flag className="size-3 text-warn" />
                    Flagged
                  </span>
                </div>
              </section>
            </div>
          </main>
        )}

        {/* Review Before Submitting Screen */}
        {mode === 'review' && (
          <main
            id="main-content"
            tabIndex={-1}
            className={
              isFlatMock
                ? 'mx-auto w-full max-w-3xl px-5 py-8 sm:px-8 sm:py-10 focus:outline-none'
                : 'mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 sm:py-10 focus:outline-none'
            }
          >
            <section
              aria-labelledby="review-heading"
              data-testid="review-before-submit"
              className={isFlatMock ? styles.reading : `mx-auto max-w-3xl ${styles.reading}`}
            >
              <h1
                ref={reviewHeadingRef}
                id="review-heading"
                tabIndex={-1}
                className="rounded-sm font-display text-display text-ink focus:outline-none"
              >
                Review before submitting
              </h1>
              <p className="mt-3 text-lead text-ink-muted">
                {isFlatMock
                  ? 'Check your progress before submitting. Blank questions are graded incorrect.'
                  : 'Check your progress across all four Scenarios before submitting. Blank questions are graded incorrect.'}
              </p>

              <dl className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(min(6rem,100%),1fr))] gap-4 rounded-2xl border border-line bg-surface p-5 sm:p-6">
                <div>
                  <dt className="text-note text-ink-faint">Answered</dt>
                  <dd
                    data-testid="review-answered-count"
                    className="mt-1 text-lead font-medium text-ink tabular-nums"
                  >
                    {answeredCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-note text-ink-faint">Unanswered</dt>
                  <dd
                    data-testid="review-unanswered-count"
                    className={`mt-1 text-lead font-medium tabular-nums ${
                      unansweredCount > 0 ? 'text-warn' : 'text-ink'
                    }`}
                  >
                    {unansweredCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-note text-ink-faint">Flagged</dt>
                  <dd
                    data-testid="review-flagged-count"
                    className={`mt-1 text-lead font-medium tabular-nums ${
                      flaggedCount > 0 ? 'text-warn' : 'text-ink'
                    }`}
                  >
                    {flaggedCount}
                  </dd>
                </div>
              </dl>

              {isFlatMock ? (
                <div
                  data-testid="review-flat-grid"
                  className="mt-4 overflow-hidden rounded-2xl border border-line bg-surface p-5 sm:p-6"
                >
                  <div className="flex flex-wrap gap-1.5">
                    {items.map((item) => renderReviewJumpButton(item))}
                  </div>
                </div>
              ) : (
                <div className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface px-5 sm:px-6">
                  {scenarioGroups.map((group) => (
                    <section key={group.scenarioId} className="py-4">
                      <h2 className="text-ui font-medium text-ink tabular-nums">
                        {formatScenarioHeading(group.scenarioNumber, group.title)}
                      </h2>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {group.items.map((item) => renderReviewJumpButton(item))}
                      </div>
                    </section>
                  ))}
                </div>
              )}

              <div
                aria-hidden="true"
                data-testid="review-grid-legend"
                className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-note text-ink-faint"
              >
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3 rounded-xs bg-selection" />
                  Answered (letter shown)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3 rounded-xs bg-raised" />
                  Unanswered
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Flag className="size-3 text-warn" />
                  Flagged
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CircleAlert className="size-3.5 text-bad" />
                  Not saved yet
                </span>
              </div>

              <div ref={submitFeedbackRef} className="scroll-mb-8">
                {/* Pre-Submit Blocked Guard — right above Submit button */}
                {showBlockedSubmitBox && hasPendingAnswers && blockedSubmitCopy && !isTestEnded && (
                  <div
                    role="alert"
                    data-testid="pre-submit-flush-guard"
                    className="mt-4 border-s-2 border-warn bg-surface px-4 py-3"
                  >
                    <h2 className="text-body font-medium text-ink">
                      Some answers are saved on this device only
                    </h2>
                    <p className="mt-1.5 text-ui text-ink-muted">{blockedSubmitCopy}</p>
                    <div className="action-row mt-2">
                      <button
                        type="button"
                        disabled={savingForSubmit || submitBusy || isTestEnded}
                        data-testid="flush-retry-save"
                        onClick={() => void handleRequestSubmit()}
                        className="btn-secondary"
                      >
                        Try again
                      </button>
                      <button
                        type="button"
                        disabled={savingForSubmit || submitBusy || isTestEnded}
                        data-testid="flush-submit-server-saved"
                        onClick={() => void handleSubmitWithoutUnsaved()}
                        className="btn-quiet min-h-11"
                      >
                        Submit without them
                      </button>
                    </div>
                  </div>
                )}

                {submitError && !isTestEnded && (
                  <div
                    role="alert"
                    data-testid="submit-error"
                    className="mt-4 border-s-2 border-bad bg-surface px-4 py-3 text-ui text-bad"
                  >
                    {submitError}
                  </div>
                )}

                <div className="action-row mt-4">
                  <button
                    type="button"
                    disabled={submitBusy || savingForSubmit || isTestEnded || isVerifying}
                    data-testid="confirm-submit-button"
                    onClick={() => void handleRequestSubmit()}
                    className="btn-primary btn-lg max-w-full whitespace-normal"
                  >
                    {submitBusy
                      ? 'Submitting…'
                      : savingForSubmit
                        ? 'Saving answers…'
                        : submitButtonLabel}
                  </button>
                  <button
                    type="button"
                    disabled={submitBusy || isTestEnded}
                    data-testid="back-to-questions-button"
                    onClick={() => closeReviewToQuestion()}
                    className="btn-secondary"
                  >
                    Back to questions
                  </button>
                </div>
              </div>
            </section>
          </main>
        )}
      </div>

      <AttemptAbandonDialog
        open={abandonDialogOpen}
        busy={abandonBusy}
        ended={isTestEnded}
        error={abandonError}
        triggerRef={menuTriggerRef}
        onClose={closeAbandonDialog}
        onConfirm={() => void handleConfirmAbandon()}
        kind="mock-exam"
      />
    </div>
  );
}
