'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Flag } from 'lucide-react';
import {
  clearAttemptLocalState,
  clearAttemptOfflineBuffer,
  consumeAttemptFreshStart,
  getAttemptBufferStorageKey,
  getUnconfirmedAnswerOfflineEntries,
  getUnconfirmedFlagOfflineEntries,
  isEntryAnswerConfirmed,
  readAttemptLocalState,
  readAttemptOfflineBuffer,
  writeAttemptLocalState,
  writeAttemptOfflineEntry,
  type AttemptOfflineBuffer,
} from '@/lib/assessments/offline-buffer';
import {
  ABANDON_NO_REPLY_MESSAGE,
  REVIEW_FETCH_TIMEOUT_MS,
  SUBMIT_FLUSH_WAIT_MS,
  SUBMIT_NO_REPLY_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  classifyUnsavedAnswerForPosition,
  computeSaveRetryDelayMs,
  fetchWithTimeout,
  formatBlockedSubmitBody,
  formatOfflineWaitingStatus,
  resolveSaveAnnouncementTransition,
  type SaveAnnouncementBucket,
  type VisualSaveStatus,
} from '@/lib/assessments/offline-save';
import {
  countSelectedOptions,
  formatDisplayLettersProse,
  isQuestionAnswered,
  normalizePickCount,
  normalizeSelectedOptionIds,
  resolveItemLetters,
  sameAnswer,
  toggleMultipleResponseOption,
} from '@/lib/assessments/multi-response';
import type {
  ActiveAttemptDetailDTO,
  AttemptItemDTO,
  AttemptResponseStateDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import {
  DOUBLE_CLICK_GUARD_MS,
  createDoubleClickGuard,
} from '@/lib/ui/double-click-guard';
import { AttemptOptions } from './AttemptOptions';
import { AttemptQuestionChoices } from './AttemptQuestionChoices';
import styles from './assessment-runner.module.css';
import { AttemptAbandonDialog } from './AttemptAbandonDialog';
import { PlainMarkdown } from './PlainMarkdown';
import {
  adjustServerOffsetMs,
  buildSaveResponseRequestBody,
  clearReviewHashIfDirect,
  hasPushedQuestionEntryBeforeReview,
  getAnswersNewerThanServer,
  hasUncertainAnswerSave,
  hydrateResponsesFromDeviceBuffer,
  isReviewHistoryActive,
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
} from './runner-sync';

const VERIFY_TIMEOUT_MS = 5_000;

export interface TopicTestRunnerProps {
  initialAttempt: ActiveAttemptDetailDTO;
}

type NavFilter = 'all' | 'unanswered' | 'flagged';
type RunnerMode = 'question' | 'review';
type EndedElsewhereState = { reason: 'submitted' | 'abandoned'; href: string };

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

export function TopicTestReviewSelectionBadge({
  item,
  response,
}: {
  item: Pick<AttemptItemDTO, 'pickCount' | 'options'>;
  response?: Pick<AttemptResponseStateDTO, 'selectedOptionId' | 'selectedOptionIds'>;
}) {
  const itemPickCount = normalizePickCount(item.pickCount);
  if (itemPickCount !== null) {
    const { selectedLetters } = resolveItemLetters({
      options: item.options,
      selectedOptionId: response?.selectedOptionId,
      selectedOptionIds: response?.selectedOptionIds,
    });
    if (selectedLetters.length === itemPickCount) {
      return (
        <span className="tag text-accent">
          Selected {formatDisplayLettersProse(selectedLetters)}
        </span>
      );
    }
    if (selectedLetters.length > 0) {
      return (
        <span className="tag text-warn">
          Unanswered ({selectedLetters.length} of {itemPickCount} selected)
        </span>
      );
    }
    return <span className="tag text-warn">Unanswered</span>;
  }

  const chosenOption = response?.selectedOptionId
    ? item.options.find((o) => o.optionId === response.selectedOptionId)
    : null;
  if (chosenOption) {
    return <span className="text-ink">Selected {chosenOption.displayLetter}</span>;
  }
  return <span className="text-ink-muted">Unanswered</span>;
}

/**
 * Plain deterministic single-column Topic Test runner.
 * STRICTLY ZERO A2UI runtime imports and ZERO Course navigation (TopNav).
 */
export function TopicTestRunner({ initialAttempt }: TopicTestRunnerProps) {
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
  const [questionScrollResetKey, setQuestionScrollResetKey] = useState<number>(0);
  const [questionAnnouncement, setQuestionAnnouncement] = useState<string>('');
  const [saveAnnouncement, setSaveAnnouncement] = useState<string>('');

  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [inFlightCount, setInFlightCount] = useState<number>(0);
  const [pendingAnswerPositions, setPendingAnswerPositions] = useState<number[]>([]);
  const [pendingFlagPositions, setPendingFlagPositions] = useState<number[]>([]);
  const [failedAnswerPositions, setFailedAnswerPositions] = useState<number[]>([]);
  const [failedFlagPositions, setFailedFlagPositions] = useState<number[]>([]);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);
  const [endedElsewhere, setEndedElsewhere] = useState<EndedElsewhereState | null>(null);

  const [savingForSubmit, setSavingForSubmit] = useState<boolean>(false);
  const [showBlockedSubmitBox, setShowBlockedSubmitBox] = useState<boolean>(false);
  const [submitFeedbackScrollNonce, setSubmitFeedbackScrollNonce] = useState<number>(0);
  const [submitBusy, setSubmitBusy] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNoReplyPolling, setSubmitNoReplyPolling] = useState<boolean>(false);

  const [abandonDialogOpen, setAbandonDialogOpen] = useState<boolean>(false);
  const [abandonBusy, setAbandonBusy] = useState<boolean>(false);
  const [abandonError, setAbandonError] = useState<string | null>(null);

  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const questionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const submitFeedbackRef = useRef<HTMLDivElement | null>(null);
  const pendingQuestionFocusRef = useRef<boolean>(false);
  const pendingReviewFocusRef = useRef<boolean>(false);
  const prevNextGuardRef = useRef(createDoubleClickGuard());
  const reviewSwapGuardRef = useRef(createDoubleClickGuard());
  const reviewClickSpotRef = useRef<{
    rect: { left: number; top: number; right: number; bottom: number };
    x: number | null;
    y: number | null;
  } | null>(null);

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
  const uncertainAnswerSavesRef = useRef<UncertainAnswerSaves>(new Map());
  const serverAnswerTimesRef = useRef<ServerAnswerTimes>(new Map());
  const pageServerNowRef = useRef<string | undefined>(initialAttempt.serverNow);
  const serverOffsetMsRef = useRef<number>(
    initialAttempt.serverNow && Number.isFinite(Date.parse(initialAttempt.serverNow))
      ? Date.parse(initialAttempt.serverNow) - Date.now()
      : 0
  );
  const lastClickServerMsRef = useRef<number>(0);

  const currentPositionRef = useRef<number>(currentPosition);
  currentPositionRef.current = currentPosition;
  const modeRef = useRef<RunnerMode>(mode);
  modeRef.current = mode;
  const isVerifyingRef = useRef<boolean>(isVerifying);
  isVerifyingRef.current = isVerifying;
  const endedElsewhereRef = useRef<EndedElsewhereState | null>(endedElsewhere);
  endedElsewhereRef.current = endedElsewhere;
  const pendingAnswerPositionsRef = useRef<number[]>(pendingAnswerPositions);
  pendingAnswerPositionsRef.current = pendingAnswerPositions;
  const pendingFlagPositionsRef = useRef<number[]>(pendingFlagPositions);
  pendingFlagPositionsRef.current = pendingFlagPositions;
  const submitNoReplyPollingRef = useRef<boolean>(submitNoReplyPolling);
  submitNoReplyPollingRef.current = submitNoReplyPolling;
  const prevAnnouncedBucketRef = useRef<SaveAnnouncementBucket>('saved');

  const isMountedRef = useRef<boolean>(true);
  const redirectedRef = useRef<boolean>(false);
  const isFreshStartRef = useRef<boolean | null>(null);
  const hasLocalPositionRef = useRef<boolean>(false);
  const verifyTokenRef = useRef<number>(0);
  const verifyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const pendingReplaceUrlRef = useRef<string | null>(null);
  const pendingReplaceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitAttemptTokenRef = useRef<number>(0);
  const reviewFetchTokenRef = useRef<number>(0);

  const retryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const retryAttemptsRef = useRef<Map<string, number>>(new Map());
  const inFlightPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());

  const submitPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitPollAttemptRef = useRef<number>(0);
  const submitPollInFlightRef = useRef<boolean>(false);

  const resultsPath = `/attempts/${encodeURIComponent(attemptId)}/results`;
  const fallbackReturnUrl = initialAttempt.returnUrl || '/course';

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

  const markEndedElsewhere = useCallback(
    (reason: 'submitted' | 'abandoned', href: string) => {
      clearAllSaveRetryTimers();
      stopSubmitNoReplyPolling();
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

  const replaceOutOfAttempt = useCallback(
    (targetUrl: string) => {
      if (redirectedRef.current) return;
      redirectedRef.current = true;
      clearAllSaveRetryTimers();
      stopSubmitNoReplyPolling();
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

  const syncAttemptWithServer = useCallback(
    async (options?: { blocking?: boolean; redirectOnEnded?: boolean }) => {
      const blocking = Boolean(options?.blocking);
      const redirectOnEnded = options?.redirectOnEnded ?? blocking;
      if (!isMountedRef.current || redirectedRef.current) return;

      let token = verifyTokenRef.current;
      let signal: AbortSignal | undefined;

      if (blocking) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          clearVerifyTimers();
          setIsVerifying(false);
          return;
        }
        clearVerifyTimers();
        token = verifyTokenRef.current + 1;
        verifyTokenRef.current = token;
        const controller = new AbortController();
        verifyAbortRef.current = controller;
        signal = controller.signal;
        setIsVerifying(true);
        verifyTimeoutRef.current = setTimeout(() => {
          verifyTimeoutRef.current = null;
          if (verifyAbortRef.current === controller) {
            verifyAbortRef.current = null;
          }
          controller.abort();
          if (isMountedRef.current && verifyTokenRef.current === token && !redirectedRef.current) {
            setIsVerifying(false);
          }
        }, VERIFY_TIMEOUT_MS);
      }

      const unlockIfCurrent = () => {
        if (!blocking) return;
        if (verifyTimeoutRef.current !== null && verifyTokenRef.current === token) {
          clearTimeout(verifyTimeoutRef.current);
          verifyTimeoutRef.current = null;
        }
        if (isMountedRef.current && verifyTokenRef.current === token && !redirectedRef.current) {
          setIsVerifying(false);
        }
      };

      try {
        const sentAtMs = Date.now();
        const res = await fetchWithTimeout(
          `/api/attempts/${encodeURIComponent(attemptId)}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
            ...(signal ? { signal } : {}),
          },
          blocking ? VERIFY_TIMEOUT_MS : TEST_REQUEST_TIMEOUT_MS
        );
        if (!isMountedRef.current || signal?.aborted || redirectedRef.current) return;

        if (res.status === 401) {
          setSessionExpired(true);
          unlockIfCurrent();
          return;
        }
        if (!res.ok) {
          unlockIfCurrent();
          return;
        }

        setSessionExpired(false);
        const fresh = (await res.json()) as ActiveAttemptDetailDTO;
        if (!isMountedRef.current || signal?.aborted || redirectedRef.current) return;

        syncServerClock(fresh.serverNow, sentAtMs);

        if (fresh.status === 'submitted' || fresh.status === 'expired') {
          if (redirectOnEnded || submitNoReplyPollingRef.current) {
            navigateToResults(fresh.resultsUrl);
          } else {
            unlockIfCurrent();
            markEndedElsewhere('submitted', fresh.resultsUrl || resultsPath);
          }
          return;
        }

        if (fresh.status === 'abandoned') {
          if (redirectOnEnded) {
            replaceOutOfAttempt(fresh.returnUrl || fallbackReturnUrl);
          } else {
            unlockIfCurrent();
            markEndedElsewhere('abandoned', fresh.returnUrl || fallbackReturnUrl);
          }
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

        if (!hasLocalPositionRef.current) {
          const serverPos = resolveLastTouchedItemPosition(fresh.items);
          setCurrentPosition(serverPos);
          currentPositionRef.current = serverPos;
        }

        unlockIfCurrent();
      } catch {
        // Transient offline/network error or timeout: keep working against local state
        unlockIfCurrent();
      }
    },
    [
      attemptId,
      clearRetryForKey,
      clearVerifyTimers,
      fallbackReturnUrl,
      learnerId,
      markEndedElsewhere,
      navigateToResults,
      replaceOutOfAttempt,
      resultsPath,
      sendUnsavedAnswers,
      syncServerClock,
    ]
  );

  const scheduleRetryForKey = useCallback((itemPosition: number, kind: 'answer' | 'flag') => {
    if (!isMountedRef.current || redirectedRef.current || endedElsewhereRef.current) return;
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
      if (!isMountedRef.current || redirectedRef.current || endedElsewhereRef.current) return;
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
        if (!isMountedRef.current || redirectedRef.current || endedElsewhereRef.current) {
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
            if (
              errBody?.error === 'attempt_not_in_progress' ||
              errBody?.error === 'attempt_expired'
            ) {
              clearAllSaveRetryTimers();
              void syncAttemptWithServer({ blocking: false, redirectOnEnded: false });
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
      if (!isMountedRef.current || redirectedRef.current || endedElsewhereRef.current) return false;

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
      if (endedElsewhereRef.current) return;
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

  // StrictMode-safe mount/unmount lifecycle
  useLayoutEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearAllSaveRetryTimers();
      clearVerifyTimers();
      clearPendingReplaceTimer();
      if (submitPollTimerRef.current !== null) {
        clearTimeout(submitPollTimerRef.current);
        submitPollTimerRef.current = null;
      }
    };
  }, [clearAllSaveRetryTimers, clearPendingReplaceTimer, clearVerifyTimers]);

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

  const syncAttemptRef = useRef(syncAttemptWithServer);
  syncAttemptRef.current = syncAttemptWithServer;
  const retryAllPendingNowRef = useRef(retryAllPendingNow);
  retryAllPendingNowRef.current = retryAllPendingNow;
  const hydrateFromDeviceStorageRef = useRef(hydrateFromDeviceStorage);
  hydrateFromDeviceStorageRef.current = hydrateFromDeviceStorage;
  const itemsLengthRef = useRef(items.length);
  itemsLengthRef.current = items.length;

  // Synchronously hydrate device answers, saved position/review mode, and enter waiting state
  // before first paint on Back/Forward/Resume/Reload so "0/N answered" never flashes.
  useLayoutEffect(() => {
    setIsOnline(typeof navigator === 'undefined' ? true : navigator.onLine !== false);

    if (isFreshStartRef.current === null) {
      isFreshStartRef.current = consumeAttemptFreshStart(attemptId);
    }

    const hasPendingOffline = hydrateFromDeviceStorageRef.current();

    const savedState = readAttemptLocalState(learnerId, attemptId);
    const reviewHashActive = isReviewHistoryActive();
    serverOffsetMsRef.current = resolveStartOffsetMs(
      serverOffsetMsRef.current,
      pageServerNowRef.current,
      savedState
    );
    writeAttemptLocalState(learnerId, attemptId, {
      serverOffsetMs: serverOffsetMsRef.current,
      serverNowMs: parseServerNowMs(pageServerNowRef.current),
    });
    if (savedState && savedState.currentPosition !== null) {
      hasLocalPositionRef.current = true;
      const clampedPos = Math.max(
        0,
        Math.min(Math.max(0, itemsLengthRef.current - 1), savedState.currentPosition)
      );
      setCurrentPosition(clampedPos);
      currentPositionRef.current = clampedPos;
      const restoredMode: RunnerMode = reviewHashActive ? 'review' : 'question';
      setMode(restoredMode);
      modeRef.current = restoredMode;
    } else if (reviewHashActive) {
      setMode('review');
      modeRef.current = 'review';
    }

    if (!isFreshStartRef.current) {
      void syncAttemptRef.current({ blocking: true, redirectOnEnded: true });
    }

    if (hasPendingOffline && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      void retryAllPendingNowRef.current({ force: false });
    }
  }, [attemptId, learnerId]);

  // Re-verify with blocking lock on bfcache restore (`pageshow` with persisted === true)
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      hydrateFromDeviceStorage();
      void syncAttemptWithServer({ blocking: true, redirectOnEnded: true });
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [hydrateFromDeviceStorage, syncAttemptWithServer]);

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

  // Auto-flush buffered local edits & resync on reconnect; unlock verification immediately if offline
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (
        !endedElsewhereRef.current &&
        (pendingAnswerPositionsRef.current.length > 0 ||
          pendingFlagPositionsRef.current.length > 0 ||
          getUnconfirmedAnswerOfflineEntries(learnerId, attemptId).length > 0 ||
          getUnconfirmedFlagOfflineEntries(learnerId, attemptId).length > 0)
      ) {
        void retryAllPendingNow({ force: true });
      }
      if (!endedElsewhereRef.current) {
        void syncAttemptWithServer({ blocking: false, redirectOnEnded: false });
      }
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
  }, [attemptId, clearVerifyTimers, learnerId, retryAllPendingNow, syncAttemptWithServer]);

  // Sync attempt state & responses on focus and visibilitychange without disabling options
  useEffect(() => {
    const onFocus = () => {
      if (endedElsewhereRef.current) return;
      void syncAttemptWithServer({ blocking: false, redirectOnEnded: false });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !endedElsewhereRef.current) {
        void syncAttemptWithServer({ blocking: false, redirectOnEnded: false });
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncAttemptWithServer]);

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
      setMode(nextMode);
      modeRef.current = nextMode;
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: currentPositionRef.current,
        mode: nextMode,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [attemptId, cancelPendingSubmit, clearPendingReplaceTimer, learnerId, router]);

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
      if (isVerifyingRef.current || endedElsewhereRef.current) return;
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
    if (submitBusy || endedElsewhereRef.current) return;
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
        void syncAttemptWithServer({ blocking: false, redirectOnEnded: false });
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
    if (submitBusy || savingForSubmit || endedElsewhereRef.current) return;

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
    if (submitBusy || endedElsewhereRef.current) return;
    submitAttemptTokenRef.current += 1;
    setSavingForSubmit(false);
    await executeServerSubmit();
  };

  const handleConfirmAbandon = async () => {
    if (abandonBusy || endedElsewhereRef.current) return;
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

      if (res.status === 409 && body?.error === 'attempt_already_finalized') {
        setAbandonDialogOpen(false);
        void syncAttemptWithServer({ blocking: false, redirectOnEnded: false });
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

  const totalQuestions = items.length;

  const openReviewScreenImmediate = useCallback(() => {
    if (modeRef.current === 'review' || endedElsewhereRef.current) return;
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
  }, [attemptId, learnerId]);

  const requestOpenReviewScreen = useCallback(
    async (e?: React.MouseEvent<HTMLButtonElement>) => {
      if (modeRef.current === 'review' || reviewLoading || endedElsewhereRef.current) return;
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
        syncServerClock(fresh.serverNow, sentAtMs);
        if (fresh.status === 'submitted' || fresh.status === 'expired') {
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
      }
    } catch {
      // Offline or 5s timeout: open Review with device answers
    } finally {
      if (isMountedRef.current && reviewFetchTokenRef.current === token) {
        setReviewLoading(false);
        if (!redirectedRef.current && !endedElsewhereRef.current) {
          openReviewScreenImmediate();
        }
      }
    }
  }, [
    attemptId,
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
      if (endedElsewhereRef.current) return;
      cancelPendingSubmit();
      const nextPos =
        typeof targetPos === 'number'
          ? Math.max(0, Math.min(Math.max(0, totalQuestions - 1), targetPos))
          : currentPositionRef.current;
      const targetItem = items[nextPos];
      const questionNum = (targetItem?.itemPosition ?? nextPos) + 1;
      pendingQuestionFocusRef.current = true;
      hasLocalPositionRef.current = true;
      setCurrentPosition(nextPos);
      currentPositionRef.current = nextPos;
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

  const jumpToQuestion = useCallback(
    (nextPos: number) => {
      if (endedElsewhereRef.current) return;
      const clamped = Math.max(0, Math.min(Math.max(0, totalQuestions - 1), nextPos));
      const targetItem = items[clamped];
      const questionNum = (targetItem?.itemPosition ?? clamped) + 1;
      pendingQuestionFocusRef.current = true;
      hasLocalPositionRef.current = true;
      setCurrentPosition(clamped);
      currentPositionRef.current = clamped;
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
    [attemptId, closeReviewToQuestion, items, learnerId, totalQuestions]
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

  // On question navigation or Back to questions, scroll back to top and move keyboard focus to the question heading
  useEffect(() => {
    if (mode !== 'question' || !pendingQuestionFocusRef.current) return;
    pendingQuestionFocusRef.current = false;
    const scrollToTop = () => {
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

  const filteredItems = useMemo(() => {
    if (navFilter === 'unanswered') {
      return items.filter((item) => {
        const resp = responses[item.itemPosition];
        return !isQuestionAnswered(item.pickCount, resp?.selectedOptionIds, resp?.selectedOptionId);
      });
    }
    if (navFilter === 'flagged') {
      return items.filter((item) => Boolean(responses[item.itemPosition]?.flagged));
    }
    return items;
  }, [items, navFilter, responses]);

  const currentItem = items[currentPosition] ?? items[0];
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

  // Announce "Not saved yet" and "Saved" strictly once per state change
  useEffect(() => {
    if (abandonDialogOpen || endedElsewhere || sessionExpired) return;
    const transition = resolveSaveAnnouncementTransition(
      prevAnnouncedBucketRef.current,
      visualSaveStatus
    );
    prevAnnouncedBucketRef.current = transition.nextBucket;
    if (transition.announcement !== null) {
      setSaveAnnouncement(transition.announcement);
    }
  }, [abandonDialogOpen, endedElsewhere, sessionExpired, visualSaveStatus]);

  const buildBlockedSubmitCopy = () => {
    const blankNumbers: number[] = [];
    const earlierNumbers: number[] = [];
    const unsureNumbers: number[] = [];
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
      }
    }
    return formatBlockedSubmitBody(blankNumbers, earlierNumbers, unsureNumbers);
  };
  // Not memoized: refs hold whether a save got its reply.
  const blockedSubmitCopy = showBlockedSubmitBox ? buildBlockedSubmitCopy() : '';

  const isEndedElsewhere = endedElsewhere !== null;
  const isInteractionDisabled = isVerifying || isEndedElsewhere;
  const showSaveIssueSubBar =
    !isEndedElsewhere &&
    !sessionExpired &&
    (visualSaveStatus === 'offline' || visualSaveStatus === 'failed');
  const showHeaderStatus = !showSaveIssueSubBar && !(sessionExpired && !isEndedElsewhere);

  const submitButtonLabel =
    unansweredCount > 0
      ? `Submit with ${unansweredCount} unanswered`
      : 'Submit topic test';
  const isNextDisabled = currentPosition >= totalQuestions - 1 || isEndedElsewhere;

  const signInHref = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}`)}`;

  return (
    <div
      data-testid="topic-test-runner"
      onClickCapture={handleRunnerClickCapture}
      className={`min-h-dvh bg-canvas text-ink ${styles.topic}`}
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
        <div className="sticky top-0 z-30">
          <header className="glass-chrome min-h-14 border-x-0 border-t-0">
            <div className="mx-auto flex min-h-14 w-full max-w-3xl flex-wrap items-center justify-between gap-x-2 gap-y-1 px-5 py-1.5 sm:px-8">
              <div className="min-w-[min(8rem,100%)] flex-1">
                <p className="break-words text-ui font-medium text-ink">{title}</p>
                <p className="text-note text-ink-muted">No time limit · Without the Tutor</p>
              </div>

              <div className="flex max-w-full flex-wrap items-center gap-2 sm:gap-3">
                {showHeaderStatus && (
                  <span
                    data-testid="save-status"
                    className={`text-note ${
                      !isEndedElsewhere && visualSaveStatus === 'saving'
                        ? 'text-ink-muted'
                        : 'text-ink-faint'
                    }`}
                  >
                    {!isEndedElsewhere && visualSaveStatus === 'saving' ? 'Saving…' : 'Saved'}
                  </span>
                )}

                <AttemptOptions
                  triggerRef={menuTriggerRef}
                  menuRef={menuPanelRef}
                  ended={isEndedElsewhere}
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

          {showSaveIssueSubBar && (
            <div
              data-testid="save-status-bar"
              className={styles.notice}
            >
              <button
                type="button"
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
        </div>

        {sessionExpired && !isEndedElsewhere && (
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
              <Link href={signInHref} className="btn-quiet min-h-11 text-accent">
                Sign in to save your answers
              </Link>
            </div>
          </div>
        )}

        {endedElsewhere && (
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

        <main
          id="main-content"
          tabIndex={-1}
          className={`mx-auto w-full max-w-3xl px-5 py-6 sm:px-8 sm:py-10 focus:outline-none ${styles.reading}`}
        >
          {/* Active Question View — Question 1 starts above the fold on mobile, navigator below */}
          {mode === 'question' && currentItem && (
            <>
              <section
                aria-labelledby="question-heading"
                data-testid="active-question-panel"
                className="rounded-2xl border border-line bg-surface p-6 sm:p-8"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h1
                    ref={questionHeadingRef}
                    id="question-heading"
                    tabIndex={-1}
                    data-testid="question-counter"
                    className="rounded-sm text-ui font-medium text-ink-muted tabular-nums focus:outline-none"
                  >
                    Question {currentItem.itemPosition + 1} of {totalQuestions}
                  </h1>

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

                <div
                  data-testid="question-stem"
                  className="mt-4 text-lead font-medium text-ink"
                >
                  <PlainMarkdown
                    text={currentItem.stemMarkdown}
                    allowLinks={false}
                    headingBaseLevel={2}
                  />
                </div>

                {isVerifying && !isEndedElsewhere && (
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
                      disabled={currentPosition === 0 || isEndedElsewhere}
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
                    disabled={isEndedElsewhere || reviewLoading}
                    aria-busy={reviewLoading || undefined}
                    data-testid="review-submit-button"
                    onClick={(e) => void requestOpenReviewScreen(e)}
                    className={`${isNextDisabled ? 'btn-primary' : 'btn-secondary'} min-w-0 max-w-full text-center wrap-anywhere`}
                  >
                    Review &amp; submit
                  </button>
                </div>
              </section>

              {/* Question Navigator — below active question card */}
              <section
                aria-label="Question navigator"
                data-testid="question-navigator"
                className="mt-6 rounded-2xl border border-line bg-surface p-4 sm:p-5"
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

                {filteredItems.length === 0 ? (
                  <p data-testid="nav-filter-empty" className="mt-3 text-note text-ink-faint">
                    No questions match this filter.
                  </p>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {filteredItems.map((item) => {
                      const resp = responses[item.itemPosition];
                      const itemPickCount = normalizePickCount(item.pickCount);
                      const selectedCount = countSelectedOptions(
                        resp?.selectedOptionIds,
                        resp?.selectedOptionId
                      );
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
                          disabled={isEndedElsewhere}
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
                              className={`size-3.5 ${isCurrent ? 'text-accent-ink' : 'text-warn'}`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div
                  aria-hidden="true"
                  data-testid="question-navigator-legend"
                  className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-3 text-note text-ink-faint"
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
            </>
          )}

          {/* Review Before Submitting Screen */}
          {mode === 'review' && (
            <section
              aria-labelledby="review-heading"
              data-testid="review-before-submit"
              className="mt-2"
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
                Confirm your picks below. You can jump back to any question before submitting.
              </p>

              {/* Summary counts */}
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

              {/* Question Review List */}
              <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {items.map((item) => {
                  const resp = responses[item.itemPosition];
                  const isCurrent = item.itemPosition === currentPosition;
                  const isFlagged = Boolean(resp?.flagged);
                  const isPendingLocal = pendingAnswerPositions.includes(item.itemPosition);

                  return (
                    <li key={item.itemPosition}>
                      <button
                        type="button"
                        disabled={isEndedElsewhere}
                        aria-current={isCurrent ? 'step' : undefined}
                        data-testid={`review-jump-${item.itemPosition}`}
                        onClick={() => jumpToQuestion(item.itemPosition)}
                        className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 border-s-2 px-5 py-2.5 text-left transition-colors hover:bg-raised-hover disabled:opacity-50 ${
                          isCurrent ? 'border-s-accent' : 'border-s-transparent'
                        }`}
                      >
                        <span className="text-ui font-medium text-ink tabular-nums">
                          Question {item.itemPosition + 1}
                        </span>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-note tabular-nums">
                          <TopicTestReviewSelectionBadge item={item} response={resp} />
                          {isFlagged && (
                            <span className="inline-flex items-center gap-1.5 text-warn">
                              <Flag aria-hidden="true" className="size-3.5 shrink-0" />
                              Flagged
                            </span>
                          )}
                          {isPendingLocal && (
                            <span className="text-bad">
                              Not saved yet
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div ref={submitFeedbackRef} className="scroll-mb-8">
                {/* Pre-Submit Blocked Guard — right above Submit button */}
                {showBlockedSubmitBox && hasPendingAnswers && blockedSubmitCopy && !isEndedElsewhere && (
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
                        disabled={savingForSubmit || submitBusy || isEndedElsewhere}
                        data-testid="flush-retry-save"
                        onClick={() => void handleRequestSubmit()}
                        className="btn-secondary"
                      >
                        Try again
                      </button>
                      <button
                        type="button"
                        disabled={savingForSubmit || submitBusy || isEndedElsewhere}
                        data-testid="flush-submit-server-saved"
                        onClick={() => void handleSubmitWithoutUnsaved()}
                        className="btn-quiet min-h-11"
                      >
                        Submit without them
                      </button>
                    </div>
                  </div>
                )}

                {submitError && !isEndedElsewhere && (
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
                    disabled={submitBusy || savingForSubmit || isVerifying || isEndedElsewhere}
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
                    disabled={submitBusy || isEndedElsewhere}
                    data-testid="review-back-button"
                    onClick={() => closeReviewToQuestion()}
                    className="btn-secondary"
                  >
                    Back to questions
                  </button>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      <AttemptAbandonDialog
        open={abandonDialogOpen}
        busy={abandonBusy}
        error={abandonError}
        triggerRef={menuTriggerRef}
        onClose={closeAbandonDialog}
        onConfirm={() => void handleConfirmAbandon()}
        kind="topic-test"
      />
    </div>
  );
}
